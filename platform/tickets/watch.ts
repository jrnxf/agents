// The automatic propose (ticket loop spec 5.1.1). It finds each open spec
// with the ready label from the owner, 1 or more open sub-issues, and no list
// in any state, and proposes its open sub-issues in blocker order, through
// the same code as `agents tickets propose`. Two paths lead here:
//
// 1. The sub_issues webhook schedules `proposeSpec` 15s after the last change
//    of the spec (platform/triggers/webhook.ts). It reads the spec once and
//    proposes at once. When the service list of the spec is still pending,
//    it puts the open sub-issues of now in that same list instead: the list
//    keeps its id, and no second push goes out. /to-tickets can write the
//    tickets slowly, so a sub-issue can come after the list.
// 2. Each dispatcher tick runs `watchTickets`, the fallback for a delivery
//    that never came. It proposes a spec after 2 ticks in a row with the same
//    open sub-issues.

import {
  dropSpecWatch,
  listSpecWatches,
  refuseSpec,
  repositoriesWithOpenLists,
  seeSpec,
  specsWithLists,
} from "../db/ticket-watches"
import { pendingServiceList, type TicketList } from "../db/tickets"
import { ticketAgentOf, type Registry } from "../registry"
import { maxIssuesPerRead, type ShapeRead, type ShapesRead } from "./github"
import {
  proposeTicketList,
  refreshTicketList,
  TicketReadError,
} from "./propose"
import { readyLabelReason, readyLabels } from "./ready"

import type { Db } from "../db/pool"
import type { PickModel } from "../model-pick/router"
import type { NotificationChannel } from "../notify/channel"
import type { TicketReader } from "./github"

/**
 * The ticks in a row with no change before a tick proposes. Round 1 data
 * (2026-12-09): the 3 sub-issues of a spec came within 5s of each other, so
 * one tick can see a part of them. The next tick sees them all, and the one
 * after it confirms the set.
 */
export const quietTicks = 2

export type WatchDeps = {
  db: Db
  registry: Pick<Registry, "agents">
  reader: TicketReader
  ownerLogin: string
  channel?: NotificationChannel
  pickModel?: PickModel
  log: (message: string) => void
}

export type WatchReport = {
  /** The lists that the service proposed. */
  proposed: TicketList[]
  /** The pending lists that got the sub-issues of now, in place. */
  refreshed: TicketList[]
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// What one repository needs from the shape read.
type Watched = {
  /** `owner/name`, as a trigger or an event spells it. */
  name: string
  /** The ready label of the ticket agent of the repository. */
  label: string | null
  /** True for a repository that a tickets trigger names: a label scan. */
  scan: boolean
  numbers: Set<number>
}

/** One tick of the watch. It throws only when the database fails. */
export async function watchTickets(deps: WatchDeps): Promise<WatchReport> {
  const report: WatchReport = { proposed: [], refreshed: [] }
  const watched = new Map<string, Watched>()
  function entry(name: string): Watched {
    const key = name.toLowerCase()
    let found = watched.get(key)
    if (found === undefined) {
      found = {
        name,
        label: ticketAgentOf(deps.registry, name)?.label ?? null,
        scan: false,
        numbers: new Set(),
      }
      watched.set(key, found)
    }
    return found
  }

  // A tickets trigger with no repository names none to scan. Its specs come
  // from the webhook: a sub_issues event or the label event of an
  // `issueLabel` trigger (spec 5.1.1).
  for (const agent of deps.registry.agents()) {
    for (const trigger of agent.triggers) {
      if (trigger.kind !== "tickets") continue
      for (const name of trigger.repositories ?? []) entry(name).scan = true
    }
  }
  const watches = await listSpecWatches(deps.db)
  for (const watch of watches) {
    entry(watch.repository).numbers.add(watch.specIssue)
  }
  if (watched.size === 0) return report

  const openLists = await repositoriesWithOpenLists(deps.db)
  for (const [key, repository] of watched) {
    if (repository.label === null) continue
    let read: ShapesRead
    try {
      read = await readShapes(deps.reader, repository)
    } catch (error) {
      deps.log(
        `The watch could not read the issues of ${repository.name}: ${describeError(error)}`,
      )
      continue
    }
    const watchedHere = watches
      .filter((watch) => watch.repository === key)
      .map((watch) => watch.specIssue)
    await checkSpecs(
      deps,
      { key, label: repository.label, open: openLists },
      read,
      new Set(watchedHere),
      { quiet: quietTicks, refresh: false },
      report,
    )
  }
  return report
}

/**
 * The propose that a sub_issues webhook scheduled: one read of the spec, and
 * a list at once when it qualifies. The same checks as a tick apply, so a
 * spec with a list in any state, or one that propose refused with the same
 * sub-issues, gets no new list. A pending service list of the spec gets its
 * open sub-issues in place. It throws only when the database fails.
 */
export async function proposeSpec(
  deps: WatchDeps,
  spec: { repository: string; specIssue: number },
): Promise<WatchReport> {
  const report: WatchReport = { proposed: [], refreshed: [] }
  const found = ticketAgentOf(deps.registry, spec.repository)
  if (found === undefined) return report
  let read: ShapesRead
  try {
    read = await readShapes(deps.reader, {
      name: spec.repository,
      label: found.label,
      scan: false,
      numbers: new Set([spec.specIssue]),
    })
  } catch (error) {
    deps.log(
      `The propose of ${spec.repository}#${spec.specIssue} could not read the spec: ${describeError(error)}. The next tick tries again.`,
    )
    return report
  }
  await checkSpecs(
    deps,
    {
      key: spec.repository.toLowerCase(),
      label: found.label,
      open: await repositoriesWithOpenLists(deps.db),
    },
    read,
    new Set([spec.specIssue]),
    { quiet: 0, refresh: true },
    report,
  )
  return report
}

// One read for the label scan and the first 50 numbers, then one for each
// 50 more.
async function readShapes(
  reader: TicketReader,
  repository: Watched,
): Promise<ShapesRead> {
  const labels =
    repository.scan && repository.label !== null
      ? readyLabels(repository.label)
      : []
  const numbers = [...repository.numbers]
  const read: ShapesRead = { labeled: [], issues: new Map() }
  for (let start = 0; start === 0 || start < numbers.length;) {
    const part = await reader.readShapes(
      repository.name,
      start === 0 ? labels : [],
      numbers.slice(start, start + maxIssuesPerRead),
    )
    read.labeled.push(...part.labeled)
    for (const [number, shape] of part.issues) read.issues.set(number, shape)
    start += maxIssuesPerRead
  }
  return read
}

// The open sub-issues of a spec that the service can propose, else null.
function openSubIssues(
  issue: ShapeRead,
  context: { label: string; ownerLogin: string },
): number[] | null {
  if (issue.state !== "OPEN") return null
  if (readyLabelReason(issue, context) !== null) return null
  const open = issue.subIssues
    .filter((sub) => sub.state === "OPEN")
    .map((sub) => sub.number)
  return open.length === 0 ? null : open
}

async function checkSpecs(
  deps: WatchDeps,
  repository: { key: string; label: string; open: Set<string> },
  read: ShapesRead,
  watched: ReadonlySet<number>,
  /**
   * `quiet`: the quiet ticks that a set of sub-issues needs. `refresh`: a
   * pending service list of a spec gets its open sub-issues in place.
   */
  wait: { quiet: number; refresh: boolean },
  report: WatchReport,
): Promise<void> {
  const { db } = deps
  const { key } = repository
  const context = { label: repository.label, ownerLogin: deps.ownerLogin }
  const specs = new Map<number, { issue: ShapeRead; subIssues: number[] }>()
  const candidates = [
    ...read.labeled,
    ...[...watched].flatMap((number) => read.issues.get(number) ?? []),
  ]
  for (const issue of candidates) {
    if (specs.has(issue.number)) continue
    const open = openSubIssues(issue, context)
    if (open !== null) specs.set(issue.number, { issue, subIssues: open })
  }
  // A watch whose spec is closed, lost its label, or has no open sub-issue
  // goes. A label event or the scan brings it back.
  for (const number of watched) {
    if (!specs.has(number)) await dropSpecWatch(db, key, number)
  }
  const listed = await specsWithLists(db, key, [...specs.keys()])
  for (const [specIssue, { issue, subIssues }] of specs) {
    // A list in any state ends the watch, so a denied list never comes back
    // by itself.
    if (listed.has(specIssue)) {
      if (watched.has(specIssue)) await dropSpecWatch(db, key, specIssue)
      if (wait.refresh) {
        await refreshSpec(deps, { key, specIssue, subIssues, issue }, report)
      }
      continue
    }
    const watch = await seeSpec(db, key, specIssue, subIssues)
    if (watch.quietTicks < wait.quiet || watch.refusal !== null) continue
    // The read holds the first sub-issues only.
    if (issue.subIssueCount > issue.subIssues.length) {
      await refuse(
        deps,
        { key, specIssue },
        `Spec #${specIssue} has more than ${maxIssuesPerRead} sub-issues, and a list takes ${maxIssuesPerRead} at most.`,
      )
      continue
    }
    // A new list closes a pending list of its repository, and its approval
    // closes the approved one. The spec waits until that list ends.
    if (repository.open.has(key)) {
      deps.log(
        `Spec #${specIssue} of ${key} waits: the repository has a pending or approved list.`,
      )
      continue
    }
    let result: Awaited<ReturnType<typeof proposeTicketList>>
    try {
      result = await proposeTicketList(
        {
          db,
          registry: deps.registry,
          reader: deps.reader,
          ...(deps.channel === undefined ? {} : { channel: deps.channel }),
          ...(deps.pickModel === undefined
            ? {}
            : { pickModel: deps.pickModel }),
          log: deps.log,
        },
        {
          repository: key,
          specIssue,
          issues: subIssues,
          order: "blockers",
          proposedBy: "service",
        },
      )
    } catch (error) {
      if (!(error instanceof TicketReadError)) throw error
      deps.log(error.message)
      continue
    }
    if (!result.proposed) {
      await refuse(deps, { key, specIssue }, result.reasons.join(" "))
      continue
    }
    await dropSpecWatch(db, key, specIssue)
    repository.open.add(key)
    report.proposed.push(result.list)
  }
}

// Puts the open sub-issues of a spec in its pending service list, when they
// differ from its tickets. An approved, denied or closed list, or one that
// the owner proposed, stays as it is.
async function refreshSpec(
  deps: WatchDeps,
  spec: {
    key: string
    specIssue: number
    subIssues: number[]
    issue: ShapeRead
  },
  report: WatchReport,
): Promise<void> {
  const list = await pendingServiceList(deps.db, spec.key, spec.specIssue)
  if (list === null) return
  // The read holds the first sub-issues only, so the open ones of now are
  // not all known.
  if (spec.issue.subIssueCount > spec.issue.subIssues.length) {
    deps.log(
      `The pending list ${list.id} of ${spec.key}#${spec.specIssue} keeps its tickets: the spec has more than ${maxIssuesPerRead} sub-issues, and a list takes ${maxIssuesPerRead} at most.`,
    )
    return
  }
  const now = new Set(spec.subIssues)
  if (
    list.items.length === now.size &&
    list.items.every((item) => now.has(item.issueNumber))
  ) {
    return
  }
  const name = `${spec.key}#${spec.specIssue}`
  let result: Awaited<ReturnType<typeof refreshTicketList>>
  try {
    result = await refreshTicketList(
      {
        db: deps.db,
        registry: deps.registry,
        reader: deps.reader,
        ...(deps.pickModel === undefined ? {} : { pickModel: deps.pickModel }),
        log: deps.log,
      },
      list,
      spec.subIssues,
    )
  } catch (error) {
    if (!(error instanceof TicketReadError)) throw error
    deps.log(error.message)
    return
  }
  if (!result.refreshed) {
    deps.log(
      `The pending list ${list.id} of ${name} keeps its tickets: ${result.reasons.join(" ")}`,
    )
    return
  }
  deps.log(
    `The pending list ${list.id} of ${name} now holds ${result.list.items
      .map((item) => `#${item.issueNumber}`)
      .join(", ")}.`,
  )
  report.refreshed.push(result.list)
}

// A refusal holds until the set of sub-issues changes. The owner gets one
// push for it, as the list never shows in the console.
async function refuse(
  deps: WatchDeps,
  spec: { key: string; specIssue: number },
  reason: string,
): Promise<void> {
  await refuseSpec(deps.db, spec.key, spec.specIssue, reason)
  deps.log(
    `The service could not propose the tickets of ${spec.key}#${spec.specIssue}: ${reason}`,
  )
  if (!deps.channel) return
  await deps.channel
    .send({
      title: `No list for spec #${spec.specIssue}`,
      body: `${spec.key}: ${reason}`,
      url: "/",
    })
    .catch((error: unknown) => {
      deps.log(
        `The push of the refusal of ${spec.key}#${spec.specIssue} failed: ${describeError(error)}`,
      )
    })
}
