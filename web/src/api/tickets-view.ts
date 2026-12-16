// The view model of the Tickets screen (ticket loop spec
// 5.1, 5.3, 5.4): each list as a tree, the state of each ticket in a few
// words, and the blocker question. Every word comes from a stored field.
// ticket-graph.ts turns an approved list into the graph that the section draws.
import { formatDuration } from "@jrnxf/agents/chat/client"

import type {
  ApiPullChecks,
  ApiTicket,
  ApiTicketAttempt,
  ApiTicketCard,
  ApiTicketList,
} from "@platform/http/api-types"

/**
 * What the card reads: the lists that wait or run, the lists that closed
 * lately or whose spec close is not settled, and the open questions.
 */
export type TicketsData = {
  pending: ApiTicketList[]
  approved: ApiTicketList[]
  closed: ApiTicketList[]
  cards: ApiTicketCard[]
}

/** GitHub names a repository without case, as the service compares them. */
export const sameRepository = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase()

/** The card shows when a list waits for an answer, runs or closed lately, or a card asks. */
export const showTickets = (data: TicketsData) =>
  data.pending.length +
    data.approved.length +
    data.closed.length +
    data.cards.length >
  0

export type Kind =
  | "done"
  | "pr"
  | "running"
  | "asking"
  | "ready"
  | "waiting"
  | "paused"
  | "human"
  | "changed"
  | "held"
  | "closed"
  | "released"
  | "cancelled"

/** A link of a row: a pull request on GitHub, or a run of this console. */
export type StatusLink =
  | { label: string; href: string }
  | { label: string; runId: string }

export type Status = {
  kind: Kind
  /** The state in a few words. */
  word: string
  /** One more fact: the run, the time, the attempt. */
  detail?: string
  link?: StatusLink
  /** The checks of an open pull request. Null until a tick read them. */
  checks?: ApiPullChecks | null
}

/** The check state of an open pull request in a few words: "checks running". */
export const checksWord: Record<ApiPullChecks, string> = {
  running: "checks running",
  failed: "check failed",
  conflict: "has conflicts",
  ready: "ready to merge",
  unknown: "",
}

/** The name of the pull request mark, for a screen reader and a hover. */
export function pullMarkLabel(
  checks: ApiPullChecks | null | undefined,
): string {
  switch (checks) {
    case "running":
      return "PR open, checks running"
    case "failed":
      return "PR open, a check failed"
    case "conflict":
      return "PR open, it conflicts with its base"
    case "ready":
      return "PR open, ready to merge"
    default:
      return "PR open"
  }
}

export type TreeNode = {
  n: number
  depth: number
  /** The last child of its parent: its own line ends at its elbow. */
  last: boolean
  /** For each ancestor level from 1 to depth - 1: a line runs on past this row. */
  rails: boolean[]
  hasKids: boolean
  /** The blockers in the list other than the parent. */
  also: number[]
}

/** The blocker question of a card (spec 5.4), in the words of its buttons. */
export type Question = {
  card: ApiTicketCard
  blocker: number
  /** "#41 closed without a merge". */
  headline: string
  /** "4 tickets wait on it". */
  waitLine: string
  /** "Closed as not planned, seen 12m ago. No merged pull request." */
  how: string
  releaseLabel: string
  releaseHelp: string
  cancelLabel: string
  cancelHelp: string
}

export type ListModel = {
  list: ApiTicketList
  /** The ticket numbers in list order. */
  numbers: number[]
  ticket: (n: number) => ApiTicket
  /** The blockers of a ticket that are in the list. */
  blockersIn: (n: number) => number[]
  /** The tickets of the list that name a ticket as a blocker. */
  blocksOf: (n: number) => number[]
  /** The tickets that wait on a ticket, directly or through others. */
  dependentsOf: (n: number) => number[]
  /** Null for a pending list: no ticket has started. Empty for a closed list. */
  statuses: Record<number, Status> | null
  rows: TreeNode[]
  questions: Question[]
  /** The close of the spec issue, for a closed list. Null for the others. */
  spec: SpecLine | null
  /** The tickets that count, as the badge counts them: not cancelled or left out. */
  counted: number
  badge: { tone: "attn" | "plain"; text: string }
}

/** The state of the spec issue of a closed list, in the words of the card. */
export type SpecLine = {
  tone: "attn" | "plain"
  badge: string
  /** Why the spec stays open, or that it closed. */
  text: string
  /** The words of the link to the spec issue. */
  linkLabel: string
}

/**
 * What the card says about the spec issue of a closed list. Only a close
 * that GitHub refused (a 403) asks the owner to act. The note of the service
 * says why.
 */
export function specLine(list: ApiTicketList, nowMs: number): SpecLine {
  const n = list.specIssue
  const close = list.specClose
  const open = `Open spec #${n}`
  if (close?.state === "closed") {
    return {
      tone: "plain",
      badge: "Spec closed",
      text:
        close.note ??
        (close.closedAt === null
          ? `Spec #${n} is closed.`
          : `The service closed spec #${n} ${ago(close.closedAt, nowMs)}.`),
      linkLabel: open,
    }
  }
  if (close?.state === "kept") {
    return {
      tone: "plain",
      badge: "Spec stays open",
      text: close.note ?? `Spec #${n} stays open.`,
      linkLabel: open,
    }
  }
  // Only a refusal asks the owner to act. Another failure is tried again.
  if (close?.failure === "denied" && close.note !== null) {
    return {
      tone: "attn",
      badge: "Spec stays open",
      text: close.note,
      linkLabel: `Close spec #${n} by hand`,
    }
  }
  if (close?.readFailed === true) {
    return {
      tone: "plain",
      badge: "Spec closes next",
      text: `The service could not read spec #${n} on GitHub. It tries again at the next tick.`,
      linkLabel: open,
    }
  }
  // A write that failed: the service tries again.
  if (close !== null && close.note !== null) {
    return {
      tone: "plain",
      badge: "Spec closes next",
      text: close.note,
      linkLabel: open,
    }
  }
  // Not tried yet, or the comment is posted and the close is next.
  return {
    tone: "plain",
    badge: "Spec closes next",
    text: `The list ended. The service checks spec #${n} at its next tick, and closes it when every ticket is done.`,
    linkLabel: open,
  }
}

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`

/** "#42", "#42 and #43", "#42, #43 and #44". */
export function listNames(ns: readonly number[]): string {
  const names = ns.map((n) => `#${n}`)
  if (names.length <= 1) return names.join("")
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

/** How long ago: "40s ago", "18m ago", "2h ago", "2d ago". */
export function ago(iso: string, nowMs: number): string {
  const seconds = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/**
 * How long a kept workspace stays: "2d left" and "until Dec 16", or "5h left"
 * on its last day. Null keep time: the row has none yet, so it shows "Kept".
 */
export function keepLeft(
  keepUntil: string | null,
  nowMs: number,
): { left: string; until: string | null } {
  if (keepUntil === null) return { left: "Kept", until: null }
  const at = new Date(keepUntil)
  const until = `until ${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
  const hours = Math.floor((at.getTime() - nowMs) / 3_600_000)
  if (hours < 1) return { left: "Goes soon", until }
  return {
    left: hours < 24 ? `${hours}h left` : `${Math.floor(hours / 24)}d left`,
    until,
  }
}

/** The number of a pull request link, or null. */
export function pullNumber(url: string | null): number | null {
  const match = url ? /\/pull\/(\d+)/.exec(url) : null
  return match?.[1] ? Number(match[1]) : null
}

export const issueUrl = (repository: string, n: number) =>
  `https://github.com/${repository}/issues/${n}`

function pullLink(url: string | null): StatusLink | undefined {
  const n = pullNumber(url)
  return url && n !== null ? { label: `PR #${n}`, href: url } : undefined
}

const runWord = (run: ApiTicketAttempt["run"]) =>
  run.state === "failed"
    ? `Run #${run.number} failed`
    : run.state === "cancelled"
      ? `Run #${run.number} was cancelled`
      : run.state === "succeeded"
        ? `Run #${run.number} ended`
        : `Run #${run.number}`

const closeWords: Record<ApiTicketCard["closeReason"], string> = {
  not_planned: "Closed as not planned",
  duplicate: "Closed as a duplicate",
  no_merged_pull_request: "Closed",
}

/** How far a ticket is from done. A higher rank finishes later. */
const rank: Record<Kind, number> = {
  done: 0,
  pr: 1,
  running: 2,
  asking: 2,
  ready: 3,
  human: 3,
  waiting: 4,
  paused: 4,
  held: 4,
  changed: 5,
  closed: 5,
  released: 5,
  cancelled: 5,
}

/**
 * The tickets as a tree, in list order: each dependent sits under the blocker
 * that finishes last. That is the blocker furthest from done, and on a tie the
 * later one in list order, as the loop runs the list in order. A ticket shows
 * once, and its other blockers go on an "Also waits on" line. Siblings sit in
 * the order of what the owner sees first: a ticket that needs the owner, then
 * one that runs, then the rest in list order. A dependent stays under its
 * blocker, so a branch ranks by the best ticket in it.
 */
export function treeRows(
  numbers: readonly number[],
  blockersIn: (n: number) => number[],
  statuses: Record<number, Status> | null,
): TreeNode[] {
  const rankOf = (b: number) => (statuses?.[b] ? rank[statuses[b].kind] : 0)
  // b finishes no sooner than a: a higher rank, or the same rank and later in
  // the list. A pair, so a list of any length keeps the rank first.
  const later = (b: number, a: number) =>
    rankOf(b) !== rankOf(a)
      ? rankOf(b) > rankOf(a)
      : numbers.indexOf(b) >= numbers.indexOf(a)
  const parent = new Map<number, number | null>(
    numbers.map((n) => {
      const bs = blockersIn(n)
      return [
        n,
        bs.length === 0 ? null : bs.reduce((a, b) => (later(b, a) ? b : a)),
      ]
    }),
  )
  const own = (n: number) => {
    const kind = statuses?.[n]?.kind
    return kind === "human" || kind === "asking"
      ? 0
      : kind === "running" || kind === "pr"
        ? 1
        : 2
  }
  const attention = (n: number): number =>
    Math.min(
      own(n),
      ...numbers.filter((k) => parent.get(k) === n).map(attention),
    )
  // toSorted is stable, so the rest keep their list order.
  const kids = (p: number | null) =>
    numbers
      .filter((n) => parent.get(n) === p)
      .toSorted((a, b) => attention(a) - attention(b))
  const out: TreeNode[] = []
  const walk = (n: number, depth: number, last: boolean, rails: boolean[]) => {
    const ks = kids(n)
    out.push({
      n,
      depth,
      last,
      rails,
      hasKids: ks.length > 0,
      also: blockersIn(n).filter((b) => b !== parent.get(n)),
    })
    for (const [i, k] of ks.entries()) {
      walk(
        k,
        depth + 1,
        i === ks.length - 1,
        depth === 0 ? [] : [...rails, !last],
      )
    }
  }
  for (const n of kids(null)) walk(n, 0, true, [])
  return out
}

/** The state of each ticket of an approved list, from its claim and its list. */
function statusesOf(
  list: ApiTicketList,
  m: Pick<ListModel, "ticket" | "numbers" | "dependentsOf">,
  cards: readonly ApiTicketCard[],
  liveRun: number | null,
  nowMs: number,
): Record<number, Status> {
  const asked = new Map<number, ApiTicketCard>()
  // Each held ticket, and the name of the blocker it waits on an answer about.
  // The service names the tickets that wait on the card, so the console holds
  // the same ones that a cancel would drop.
  const held = new Map<number, string>()
  for (const card of cards) {
    if (sameRepository(card.blocker.repository, list.repository)) {
      asked.set(card.blocker.number, card)
    }
    for (const d of card.dependents) {
      if (!held.has(d)) {
        held.set(
          d,
          sameRepository(card.blocker.repository, list.repository)
            ? `#${card.blocker.number}`
            : `${card.blocker.repository}#${card.blocker.number}`,
        )
      }
    }
  }
  const out: Record<number, Status> = {}
  // A blocker of the list is done when its pull request merged. It reads the
  // claim, not `out`, so a blocker later in the list counts too.
  const done = (n: number) => m.ticket(n).claim?.state === "done"
  for (const n of m.numbers) {
    const t = m.ticket(n)
    const claim = t.claim
    const current = claim?.attempts.at(-1)
    // A no-break space keeps "attempt 2" on one line when the status wraps.
    const attempt =
      claim && claim.attempt > 1 ? `attempt\u00a0${claim.attempt}` : null
    const card = asked.get(n)
    let status: Status
    if (t.cancelledAt !== null) {
      status =
        t.cancelledAt === list.answeredAt
          ? { kind: "cancelled", word: "Left out" }
          : {
              kind: "cancelled",
              word: "Cancelled",
              detail: ago(t.cancelledAt, nowMs),
            }
    } else if (card && claim?.state !== "done") {
      status = {
        kind: "closed",
        word: closeWords[card.closeReason],
        detail: "No merged pull request",
      }
    } else if (claim?.state === "done") {
      const pr = pullNumber(claim.prUrl)
      status = {
        kind: "done",
        word: "Done",
        detail: [
          `${pr === null ? "Merged" : `PR #${pr} merged`} ${ago(claim.updatedAt, nowMs)}`,
          attempt,
        ]
          .filter(Boolean)
          .join(", "),
        link: pullLink(claim.prUrl),
      }
    } else if (claim?.state === "pr_open") {
      status = {
        kind: "pr",
        word: "PR open",
        detail: [
          `Opened ${ago(claim.updatedAt, nowMs)}`,
          claim.checks ? checksWord[claim.checks] : "",
          attempt,
        ]
          .filter(Boolean)
          .join(", "),
        link: pullLink(claim.prUrl),
        checks: claim.checks,
      }
    } else if (claim?.state === "running") {
      // A claim turns running before its first run exists, so the status
      // shows Running then too, with no run link.
      const run = current?.run
      const doing = !run
        ? "Starts a run"
        : run.state === "queued"
          ? `Run #${run.number} waits in the queue`
          : run.state === "waiting"
            ? `Run #${run.number} waits for your answer`
            : run.startedAt
              ? `${run.agentId} works on it now, for ${formatDuration(
                  shown(nowMs - Date.parse(run.startedAt)),
                )}`
              : `${run.agentId} works on it now`
      const asking = run?.state === "waiting"
      status = {
        kind: asking ? "asking" : "running",
        word: asking ? "Needs you" : "Running",
        detail: [doing, attempt].filter(Boolean).join(", "),
        link: run
          ? {
              label:
                run.state === "running"
                  ? `Run #${run.number} live log`
                  : `Run #${run.number}`,
              runId: run.id,
            }
          : undefined,
      }
    } else if (claim?.state === "needs_human") {
      status = {
        kind: "human",
        word: "Needs you",
        detail: [
          current ? runWord(current.run) : null,
          `attempt\u00a0${claim.attempt}`,
        ]
          .filter(Boolean)
          .join(", "),
        link: current
          ? { label: `Run #${current.run.number}`, runId: current.run.id }
          : undefined,
      }
    } else if (claim?.state === "released") {
      status = {
        kind: "released",
        word: "Dropped",
        detail: ago(claim.updatedAt, nowMs),
      }
    } else if (t.stoppedAt !== null) {
      status = {
        kind: "changed",
        word: "Stopped",
        detail: `${(t.stopReason ?? "It changed since approval").replace(/\.$/, "")}, ${ago(t.stoppedAt, nowMs)}`,
      }
    } else if (held.has(n)) {
      status = {
        kind: "held",
        word: "Held",
        detail: `Waits on your answer about ${held.get(n)}`,
      }
    } else if (t.pausedAt !== null) {
      status = {
        kind: "paused",
        word: "Paused",
        detail: `You paused it ${ago(t.pausedAt, nowMs)}. It starts after you resume it`,
      }
    } else {
      const inList = t.blockers.filter(
        (b) =>
          !b.released &&
          sameRepository(b.repository, list.repository) &&
          m.numbers.includes(b.number),
      )
      const open = inList.filter((b) => !done(b.number)).map((b) => b.number)
      const outside = t.blockers
        .filter(
          (b) =>
            !b.released &&
            !(
              sameRepository(b.repository, list.repository) &&
              m.numbers.includes(b.number)
            ),
        )
        .map((b) =>
          sameRepository(b.repository, list.repository)
            ? `#${b.number}`
            : `${b.repository}#${b.number}`,
        )
      const blocked: Status | null =
        open.length > 0
          ? {
              kind: "waiting",
              word: "Blocked",
              detail: `Starts after ${listNames(open)} ${open.length === 1 ? "merges" : "merge"}`,
            }
          : outside.length > 0
            ? {
                kind: "waiting",
                word: "Blocked",
                detail: `Starts after ${
                  outside.length === 1
                    ? outside[0]
                    : `${outside.slice(0, -1).join(", ")} and ${outside.at(-1)}`
                } ${outside.length === 1 ? "closes" : "close"}`,
              }
            : null
      // The dispatcher has the last word: the card says ready only when the
      // last tick found the ticket ready (ticket loop spec 5.2). An open
      // blocker of the list keeps its own words, as they name the ticket to
      // wait for.
      const checked = t.dispatch
      if (open.length > 0 && blocked !== null) {
        status = blocked
      } else if (checked === null) {
        status = blocked ?? {
          kind: "waiting",
          word: "Checking",
          detail: "The dispatcher reads it within 1m",
        }
      } else if (checked.reason !== null) {
        status = {
          kind: "waiting",
          word: "Waiting",
          detail: checked.reason.replace(/\.$/, ""),
        }
      } else {
        status = {
          kind: "ready",
          word: "Ready",
          detail:
            liveRun === null ? undefined : `Starts when run #${liveRun} ends`,
        }
      }
    }
    out[n] = status
  }
  return out
}

/** The blocker question of a card, with what each answer does. */
function questionOf(
  card: ApiTicketCard,
  m: Pick<ListModel, "ticket" | "numbers" | "dependentsOf">,
  nowMs: number,
): Question {
  const blocker = card.blocker.number
  const name = (b: { repository: string; number: number }) =>
    sameRepository(b.repository, card.repository)
      ? `#${b.number}`
      : `${b.repository}#${b.number}`
  const direct = m.numbers.filter((n) =>
    m
      .ticket(n)
      .blockers.some(
        (b) =>
          sameRepository(b.repository, card.blocker.repository) &&
          b.number === blocker,
      ),
  )
  const live = (n: number) => m.ticket(n).cancelledAt === null
  // An open ticket: no claim, not cancelled, not stopped. A cancel drops
  // only these, as the push of the card counts them.
  const open = (n: number) =>
    live(n) && m.ticket(n).claim === null && m.ticket(n).stoppedAt === null
  // The tickets that wait on the blocker: each one with no claim, directly or
  // through others with no claim or a released one (spec 5.4). The service
  // names them, so the wait line, the held rows and the button agree with
  // what a cancel drops.
  const waiting = m.numbers.filter(
    (n) => card.dependents.includes(n) && live(n),
  )
  const later = waiting.filter((n) => !direct.includes(n))
  const dropped = waiting.filter(open)
  const droppedDirect = dropped.filter((n) => direct.includes(n))
  const droppedLater = dropped.filter((n) => !direct.includes(n))
  const releaseLabel = `Mark ${name(card.blocker)} done`
  const cancelLabel = `Cancel ${plural(dropped.length, "ticket")}`
  const directLive = direct.filter(live)
  const releaseHelp = [
    directLive.length > 0
      ? `${listNames(directLive)} can start.`
      : "No ticket of the list waits on it.",
    ...later.map((n) => {
      const bs = m
        .ticket(n)
        .blockers.filter(
          (b) =>
            sameRepository(b.repository, card.repository) &&
            m.numbers.includes(b.number),
        )
        .map((b) => b.number)
      return `#${n} starts after ${listNames(bs)} ${bs.length === 1 ? "merges" : "merge"}.`
    }),
  ].join(" ")
  const cancelHelp =
    dropped.length === 0
      ? "No ticket leaves the list."
      : droppedDirect.length === 0
        ? `${listNames(droppedLater)} ${droppedLater.length === 1 ? "leaves" : "leave"} the list.`
        : `${listNames(droppedDirect)} ${droppedDirect.length === 1 ? "leaves" : "leave"} the list${
            droppedLater.length > 0
              ? `, and ${listNames(droppedLater)} with ${droppedDirect.length === 1 ? "it" : "them"}, because ${droppedDirect.length === 1 ? "it blocks" : "they block"} ${droppedLater.length === 1 ? "it" : "them"}`
              : ""
          }.`
  return {
    card,
    blocker,
    headline: `${name(card.blocker)} closed without a merge`,
    waitLine: `${plural(waiting.length, "ticket")} ${waiting.length === 1 ? "waits" : "wait"} on it`,
    how: `${closeWords[card.closeReason]}, seen ${ago(card.createdAt, nowMs)}. No merged pull request.`,
    releaseLabel,
    releaseHelp,
    cancelLabel,
    cancelHelp,
  }
}

/**
 * What still holds a ticket back, for the chip on its row. A done ticket has
 * no chip. A done blocker is not waited on, and a done dependent is not
 * blocked. Blockers outside the list count as open: their state is not known here.
 */
export function openLinks(
  model: Pick<ListModel, "blockersIn" | "blocksOf" | "statuses" | "ticket">,
  t: ApiTicket,
  outside: number,
): { blocks: number[]; blockers: number } {
  const open = (n: number) => model.statuses?.[n]?.kind !== "done"
  if (!open(t.number)) return { blocks: [], blockers: 0 }
  return {
    blocks: model.blocksOf(t.number).filter(open),
    blockers: model.blockersIn(t.number).filter(open).length + outside,
  }
}

/** The card ticks once a minute: past a minute, drop the seconds that would be stale. */
function shown(ms: number) {
  const secs = Math.max(0, ms / 1000)
  return secs >= 60 ? Math.floor(secs / 60) * 60 : secs
}

/** One list of the card, with its tree, its states and its questions. */
export function listModel(
  list: ApiTicketList,
  cards: readonly ApiTicketCard[],
  liveRun: number | null,
  nowMs: number,
): ListModel {
  const numbers = list.tickets.map((t) => t.number)
  const byNumber = new Map(list.tickets.map((t) => [t.number, t]))
  const ticket = (n: number) => {
    const t = byNumber.get(n)
    if (!t) throw new Error(`The list has no ticket #${n}.`)
    return t
  }
  const blockersIn = (n: number) =>
    ticket(n)
      .blockers.filter(
        (b) =>
          sameRepository(b.repository, list.repository) &&
          byNumber.has(b.number),
      )
      .map((b) => b.number)
  const blocksOf = (n: number) =>
    numbers.filter((m) => blockersIn(m).includes(n))
  const dependentsOf = (n: number) => {
    const seen = new Set<number>()
    const visit = (m: number) => {
      for (const d of blocksOf(m)) {
        if (!seen.has(d)) {
          seen.add(d)
          visit(d)
        }
      }
    }
    visit(n)
    return numbers.filter((m) => seen.has(m))
  }
  // A closed list shows only its progress and its spec close. Since a new
  // list of a spec closes the old one, an open ticket of the old list is a
  // ticket of the new list too, and shows there once.
  const closed = list.state === "closed"
  const own = closed ? [] : cards.filter((card) => card.listId === list.id)
  const base = { numbers, ticket, dependentsOf }
  const statuses =
    list.state === "pending"
      ? null
      : closed
        ? {}
        : statusesOf(list, base, own, liveRun, nowMs)
  const questions = own.map((card) => questionOf(card, base, nowMs))
  const counted = list.tickets.filter((t) => t.cancelledAt === null)
  const done = counted.filter((t) => t.claim?.state === "done").length
  const spec = list.state === "closed" ? specLine(list, nowMs) : null
  return {
    list,
    numbers,
    ticket,
    blockersIn,
    blocksOf,
    dependentsOf,
    statuses,
    rows: treeRows(numbers, blockersIn, statuses),
    questions,
    spec,
    counted: counted.length,
    badge:
      spec !== null
        ? { tone: spec.tone, text: spec.badge }
        : list.state === "pending"
          ? { tone: "attn", text: "Waits for your approval" }
          : questions.length > 0
            ? { tone: "attn", text: plural(questions.length, "question") }
            : { tone: "plain", text: `${done} of ${counted.length} done` },
  }
}

/**
 * The lists of the card: the lists that wait for an answer first, then the
 * lists that run: the ones with a question, then the ones with a ticket that
 * needs the owner, then the others, and the ones with no open ticket last.
 * The closed lists come at the end.
 * The live run of the loop is the one claim at `running` (spec 5.5).
 */
export function ticketsModel(data: TicketsData, nowMs: number): ListModel[] {
  const liveRun =
    data.approved
      .flatMap((list) => list.tickets)
      .map((t) => t.claim)
      .find((claim) => claim?.state === "running")
      ?.attempts.at(-1)?.run.number ?? null
  const approved = data.approved.map((list) =>
    listModel(list, data.cards, liveRun, nowMs),
  )
  // What the owner must answer comes first, and a list with no open ticket
  // comes last. The sort is stable, so each group keeps the newest first.
  const ended = new Set<Kind>(["done", "released", "cancelled", "changed"])
  const rank = (m: ListModel) => {
    const kinds = Object.values(m.statuses ?? {}).map((s) => s.kind)
    if (m.questions.length > 0) return 0
    if (kinds.includes("human") || kinds.includes("asking")) return 1
    return kinds.every((k) => ended.has(k)) ? 3 : 2
  }
  // A closed list comes after the lists that run: one whose spec close
  // needs the owner first.
  const closed = data.closed
    .map((list) => listModel(list, [], liveRun, nowMs))
    .toSorted(
      (a, b) =>
        (a.spec?.tone === "attn" ? 0 : 1) - (b.spec?.tone === "attn" ? 0 : 1),
    )
  return [
    ...data.pending.map((list) => listModel(list, [], liveRun, nowMs)),
    ...approved.toSorted((a, b) => rank(a) - rank(b)),
    ...closed,
  ]
}

/**
 * The open ticket questions (app shape glossary): the blocker cards of the
 * approved lists, in the order of the Tickets screen. The Overview shows one
 * line for each.
 */
export function ticketQuestions(data: TicketsData, nowMs: number): Question[] {
  return ticketsModel(data, nowMs).flatMap((model) => model.questions)
}

/**
 * The tickets that leave a pending list when the owner unticks `out`: each
 * unticked ticket and each ticket that waits on it, directly or through
 * others. The service refuses an approval that keeps a ticket whose blocker
 * in the list is left out (spec 5.1).
 */
export function leftOutOf(model: ListModel, out: ReadonlySet<number>) {
  const leftOut = new Set<number>()
  for (const n of out) {
    for (const m of [n, ...model.dependentsOf(n)]) leftOut.add(m)
  }
  return leftOut
}

/** The unticked ticket that takes `n` out of the list with it, or null. */
export function causeOf(
  model: ListModel,
  out: ReadonlySet<number>,
  n: number,
): number | null {
  if (out.has(n)) return null
  return [...out].find((m) => model.dependentsOf(m).includes(n)) ?? null
}

/** "Approve 7", or "Approve 5 of 7" when some tickets are left out. */
export function approveLabel(kept: number, total: number): string {
  return kept === total ? `Approve ${total}` : `Approve ${kept} of ${total}`
}

/** The line under a left-out ticket. */
export function leftOutNote(
  model: ListModel,
  out: ReadonlySet<number>,
  leftOut: ReadonlySet<number>,
  n: number,
): string | null {
  if (!leftOut.has(n)) return null
  if (causeOf(model, out, n) === null) return "Left out by you"
  const by = model.blockersIn(n).filter((b) => leftOut.has(b))
  return `Left out: waits on ${listNames(by)}`
}
