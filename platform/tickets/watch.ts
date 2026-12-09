// The watch of the dispatcher (ticket loop spec 5.1.1, 5.2.1). At each tick,
// before the lists, it does two things with one shape read per repository:
//
// 1. It finds each open spec with the ready label from the owner, 1 or more
//    open sub-issues, and no list in any state. After 2 ticks in a row with
//    the same open sub-issues, it proposes them in blocker order, through the
//    same code as `agents tickets propose`.
// 2. It checks each waiting label event of an `issueLabel` trigger whose
//    label is also a ready label of the repository. After 2 ticks at which
//    the issue stays lone, the run starts. An issue that gets a parent or
//    sub-issues starts no run: the ticket loop owns it.

import {
  dropLabelWait,
  dropSpecWatch,
  listLabelWaits,
  listSpecWatches,
  refuseSpec,
  repositoriesWithOpenLists,
  seeSpec,
  specsWithLists,
  tickLabelWait,
  watchSpec,
  type LabelWait,
} from "../db/ticket-watches"
import { ticketAgentOf, type Registry } from "../registry"
import { RunRejectedError, type Executor } from "../runs/executor"
import { deliver } from "../triggers/webhook"
import { maxIssuesPerRead, type ShapeRead, type ShapesRead } from "./github"
import { proposeTicketList, TicketReadError } from "./propose"
import { readyLabelReason, readyLabels } from "./ready"

import type { Db } from "../db/pool"
import type { TicketList } from "../db/tickets"
import type { PickModel } from "../model-pick/router"
import type { NotificationChannel } from "../notify/channel"
import type { TicketReader } from "./github"

/**
 * The ticks in a row with no change before the service acts. Round 1 data
 * (2026-12-09): the 3 sub-issues of a spec came within 5s of each other, so
 * one tick can see a part of them. The next tick sees them all, and the one
 * after it confirms the set.
 */
export const quietTicks = 2

export type WatchDeps = {
  db: Db
  registry: Pick<Registry, "agents">
  reader: TicketReader
  executor: Pick<Executor, "submit">
  ownerLogin: string
  channel?: NotificationChannel
  pickModel?: PickModel
  log: (message: string) => void
}

export type WatchReport = {
  /** The lists that the service proposed at this tick. */
  proposed: TicketList[]
  /** The label events whose run started at this tick. */
  started: { agentId: string; repository: string; issueNumber: number }[]
  /** The label events that start no run, as the issue is not lone now. */
  dropped: { agentId: string; repository: string; issueNumber: number }[]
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
  waits: LabelWait[]
}

/** One tick of the watch. It throws only when the database fails. */
export async function watchTickets(deps: WatchDeps): Promise<WatchReport> {
  const report: WatchReport = { proposed: [], started: [], dropped: [] }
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
        waits: [],
      }
      watched.set(key, found)
    }
    return found
  }

  // A tickets trigger with no repository names none to scan. Its specs come
  // from the label events of an `issueLabel` trigger (spec 5.1.1).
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
  for (const wait of await listLabelWaits(deps.db)) {
    const found = entry(wait.repository)
    found.numbers.add(wait.issueNumber)
    found.waits.push(wait)
  }
  if (watched.size === 0) return report

  const openLists = await repositoriesWithOpenLists(deps.db)
  for (const [key, repository] of watched) {
    let read: ShapesRead
    try {
      read = await readShapes(deps.reader, repository)
    } catch (error) {
      deps.log(
        `The watch could not read the issues of ${repository.name}: ${describeError(error)}`,
      )
      continue
    }
    for (const wait of repository.waits) {
      await checkWait(
        deps,
        wait,
        read.issues.get(wait.issueNumber) ?? null,
        report,
      )
    }
    if (repository.label === null) continue
    const watchedHere = watches
      .filter((watch) => watch.repository === key)
      .map((watch) => watch.specIssue)
    await checkSpecs(
      deps,
      { key, label: repository.label, open: openLists },
      read,
      new Set(watchedHere),
      report,
    )
  }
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

// A waiting label event: drop it when the issue is not lone now, and start
// its run after the quiet ticks.
async function checkWait(
  deps: WatchDeps,
  wait: LabelWait,
  issue: ShapeRead | null,
  report: WatchReport,
): Promise<void> {
  const name = `${wait.repository}#${wait.issueNumber}`
  const drop = async (why: string) => {
    deps.log(`The label of ${name} starts no run of ${wait.agentId}: ${why}`)
    await dropLabelWait(deps.db, wait)
    report.dropped.push({
      agentId: wait.agentId,
      repository: wait.repository,
      issueNumber: wait.issueNumber,
    })
  }
  if (!deps.registry.agents().some((agent) => agent.id === wait.agentId)) {
    await drop("the agent is gone.")
    return
  }
  if (issue === null || issue.state !== "OPEN") {
    await drop("the issue is closed, or the App cannot read it.")
    return
  }
  if (issue.parent !== null) {
    await drop(`it is a sub-issue of #${issue.parent}, so the list runs it.`)
    return
  }
  if (issue.subIssueCount > 0) {
    // A spec: the automatic propose takes it from the next tick on.
    await watchSpec(deps.db, wait.repository.toLowerCase(), wait.issueNumber)
    await drop("it has sub-issues, so it is a spec.")
    return
  }
  if ((await tickLabelWait(deps.db, wait)) < quietTicks) return
  let outcome: Awaited<ReturnType<typeof deliver>>
  try {
    outcome = await deliver({
      db: deps.db,
      executor: deps.executor,
      agentId: wait.agentId,
      deliveryId: wait.deliveryId,
      event: wait.event,
      input: wait.input,
      ...(wait.groupKey === null ? {} : { groupKey: wait.groupKey }),
      issue: wait.issueNumber,
      repository: wait.repository,
      log: deps.log,
    })
  } catch (error) {
    // The agent cannot run now (no env, or the service stops). The next
    // tick tries again.
    if (!(error instanceof RunRejectedError)) throw error
    deps.log(
      `The label run of ${name} could not start: ${describeError(error)}`,
    )
    return
  }
  // A busy delivery has a claim with no run yet. The next tick looks again.
  if (outcome.kind === "busy") return
  await dropLabelWait(deps.db, wait)
  if (outcome.kind === "started") {
    report.started.push({
      agentId: wait.agentId,
      repository: wait.repository,
      issueNumber: wait.issueNumber,
    })
  }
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
      continue
    }
    const watch = await seeSpec(db, key, specIssue, subIssues)
    if (watch.quietTicks < quietTicks || watch.refusal !== null) continue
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
