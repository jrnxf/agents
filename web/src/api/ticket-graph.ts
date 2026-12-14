// The view model of the ticket graph on the home screen: the open tickets of
// one approved list as columns by dependency depth, with the edges between
// them. Every word comes from the list model of tickets-view.ts.
import {
  checksWord,
  issueUrl,
  pullNumber,
  sameRepository,
  type Kind,
  type ListModel,
  type StatusLink,
  type TicketsData,
} from "./tickets-view"

import type { ApiPullChecks } from "@platform/http/api-types"

/** The dot of a node. The legend names each one. */
export type NodeMark =
  | "ready"
  | "blocked"
  | "queued"
  | "running"
  | "pr"
  | "attn"

export type GraphNode = {
  n: number
  title: string
  kind: Kind
  mark: NodeMark
  /** The state at the right of the meta row: "ready", "after #216". */
  note: string
  /** The state as a sentence, for the tooltip. */
  detail: string
  /** The checks of an open pull request, for the color of its mark. */
  checks: ApiPullChecks | null
  /** The run that works on the ticket now. Its start is null until it starts. */
  run: { number: number; agentId: string; since: number | null } | null
  /** The run, the pull request, or the issue on GitHub, from the dialog of the node. */
  link: StatusLink
  /**
   * What waits on the owner at the node, or null when nothing waits:
   * "review" for a ticket that needs the owner, "question:<card>" for a
   * blocker question, "approval" for a list that waits for an answer, and
   * "ticket:<n>" for a ticket with no claim, with its reason and Pause.
   */
  item: string | null
}

export type TicketGraph = {
  /** The nodes by dependency depth. Each column is in lane order. */
  columns: GraphNode[][]
  /** Blocker first. A blocker that another path already implies has no edge. */
  edges: [from: number, to: number][]
  /** The ids of the blocker cards that no node of the graph can show. */
  loose: string[]
}

/** A ticket with no claim: its node opens its reason and Pause. */
const unclaimed: ReadonlySet<Kind> = new Set(["ready", "waiting", "paused"])

/** A ticket with one of these states is over, so the graph leaves it out. */
const OVER: ReadonlySet<Kind> = new Set(["done", "released", "cancelled"])

const markOf: Record<Kind, NodeMark> = {
  done: "blocked",
  released: "blocked",
  cancelled: "blocked",
  ready: "ready",
  pr: "pr",
  running: "running",
  asking: "attn",
  human: "attn",
  waiting: "blocked",
  paused: "blocked",
  held: "blocked",
  changed: "blocked",
  closed: "blocked",
}

/** "after #12, #13": the blockers that a ticket still waits on. */
function afterNote(model: ListModel, n: number): string {
  const list = model.list
  const open = model.ticket(n).blockers.filter((b) => !b.released)
  const inList = open.filter(
    (b) =>
      sameRepository(b.repository, list.repository) &&
      model.numbers.includes(b.number) &&
      model.statuses?.[b.number]?.kind !== "done",
  )
  const outside = open.filter(
    (b) =>
      !(
        sameRepository(b.repository, list.repository) &&
        model.numbers.includes(b.number)
      ),
  )
  // The blockers of the list come first, as the status sentence names them.
  const names = (inList.length > 0 ? inList : outside).map((b) =>
    sameRepository(b.repository, list.repository)
      ? `#${b.number}`
      : `${b.repository}#${b.number}`,
  )
  return names.length > 0 ? `after ${names.join(", ")}` : ""
}

function nodeOf(model: ListModel, n: number): GraphNode | null {
  const status = model.statuses?.[n]
  if (!status || OVER.has(status.kind)) return null
  const t = model.ticket(n)
  const run = t.claim?.attempts.at(-1)?.run
  const live = status.kind === "running" || status.kind === "asking"
  const since = run?.startedAt ? Date.parse(run.startedAt) : null
  const pr = pullNumber(t.claim?.prUrl ?? null)
  const notes: Record<Kind, string> = {
    done: "",
    released: "",
    cancelled: "",
    ready: "ready",
    pr: [
      pr === null ? "PR open" : `PR #${pr}`,
      status.checks ? checksWord[status.checks] : "",
    ]
      .filter(Boolean)
      .join(" · "),
    // The agent and the timer stand in for the word of a run that works.
    running:
      run?.state === "queued" ? "queued" : since === null ? "starting" : "",
    asking: "needs you",
    human: "needs you",
    // With no blocker, the word of the dispatcher: "waiting", "checking".
    waiting:
      status.kind === "waiting"
        ? afterNote(model, n) || status.word.toLowerCase()
        : "",
    paused: "paused",
    held: "held",
    changed: "stopped",
    closed: "closed",
  }
  return {
    n,
    title: t.title,
    kind: status.kind,
    // A claimed ticket whose run waits in the run queue does not run yet.
    mark:
      status.kind === "running" && run?.state === "queued"
        ? "queued"
        : markOf[status.kind],
    note: notes[status.kind],
    detail: [status.word, status.detail].filter(Boolean).join(": "),
    checks: status.kind === "pr" ? (status.checks ?? null) : null,
    run:
      live && run ? { number: run.number, agentId: run.agentId, since } : null,
    link: status.link ?? {
      label: `#${n}`,
      href: issueUrl(model.list.repository, n),
    },
    item:
      status.kind === "human"
        ? `review:${n}`
        : unclaimed.has(status.kind)
          ? `ticket:${n}`
          : null,
  }
}

/** A ticket of a list that waits for an answer. No ticket has a state yet. */
function pendingNode(model: ListModel, n: number): GraphNode {
  const t = model.ticket(n)
  return {
    n,
    title: t.title,
    kind: "waiting",
    mark: "attn",
    note: "",
    detail: "Waits for your approval",
    checks: null,
    run: null,
    link: { label: `#${n}`, href: issueUrl(model.list.repository, n) },
    item: "approval",
  }
}

/**
 * The open tickets of a list as a graph. A ticket sits one column after its
 * last open blocker, so a ticket whose blockers are all done starts in the
 * first column. A list that waits for an answer shows each of its tickets.
 * A blocker question opens from the node of its blocker, or from the first
 * ticket that waits on it when the blocker is not in the graph.
 */
export function ticketGraph(model: ListModel): TicketGraph {
  const nodes = new Map<number, GraphNode>()
  const pending = model.statuses === null
  for (const n of model.numbers) {
    const node = pending ? pendingNode(model, n) : nodeOf(model, n)
    if (node) nodes.set(n, node)
  }
  const loose: string[] = []
  for (const q of model.questions) {
    // A blocker of another repository is not a ticket of this list.
    const own = sameRepository(q.card.blocker.repository, model.list.repository)
    const host = [...(own ? [q.blocker] : []), ...q.card.dependents]
      .map((n) => nodes.get(n))
      .find(
        (node) =>
          node !== undefined &&
          (node.item === null || node.item.startsWith("ticket:")),
      )
    if (host) {
      host.item = `question:${q.card.id}`
      host.mark = "attn"
    } else loose.push(q.card.id)
  }
  const shown = [...nodes.keys()]
  const parents = new Map(
    shown.map((n) => [n, model.blockersIn(n).filter((b) => nodes.has(b))]),
  )

  // The depth is the longest path from a ticket with no open blocker. A list
  // with a cycle is refused by the service, and the guard keeps a bad one
  // from a loop here.
  const depths = new Map<number, number>()
  const walking = new Set<number>()
  const depthOf = (n: number): number => {
    const known = depths.get(n)
    if (known !== undefined) return known
    if (walking.has(n)) return 0
    walking.add(n)
    const depth = Math.max(
      0,
      ...(parents.get(n) ?? []).map((p) => depthOf(p) + 1),
    )
    walking.delete(n)
    depths.set(n, depth)
    return depth
  }

  // Each ticket that a ticket waits on, directly or through others.
  const before = new Map<number, Set<number>>()
  const beforeOf = (n: number): Set<number> => {
    const known = before.get(n)
    if (known) return known
    const out = new Set<number>()
    before.set(n, out)
    for (const p of parents.get(n) ?? []) {
      out.add(p)
      for (const q of beforeOf(p)) out.add(q)
    }
    return out
  }

  const columns: GraphNode[][] = []
  for (const n of shown) {
    const node = nodes.get(n)
    if (node) (columns[depthOf(n)] ??= []).push(node)
  }
  // A column sits in the order of the blockers on its left, so fewer edges
  // cross. toSorted is stable, so a tie keeps the list order.
  const lane = new Map<number, number>()
  const laneOf = (n: number) =>
    (lane.get(n) ?? 0) / Math.max(1, columns[depthOf(n)]?.length ?? 1)
  for (const [d, column] of columns.entries()) {
    const mean = (n: number) => {
      const ps = parents.get(n) ?? []
      return ps.length === 0
        ? 0
        : ps.reduce((sum, p) => sum + laneOf(p), 0) / ps.length
    }
    const sorted =
      d === 0 ? column : column.toSorted((a, b) => mean(a.n) - mean(b.n))
    columns[d] = sorted
    for (const [i, node] of sorted.entries()) lane.set(node.n, i)
  }

  const edges: [number, number][] = []
  for (const n of shown) {
    const ps = parents.get(n) ?? []
    for (const p of ps) {
      const implied = ps.some((q) => q !== p && beforeOf(q).has(p))
      if (!implied) edges.push([p, n])
    }
  }
  return { columns, edges, loose }
}

/** The narrowest node that still reads: a chain that needs less wraps. */
export const NODE_MIN = 170
/** The space between two columns, where an edge runs. The grid sets it as gap-x-12. */
export const COLUMN_GAP = 48
/** The space on each side of a wrapped graph, where a return edge turns. The grid sets it as px-4. */
export const WRAP_PAD = 16
/** The columns of the least node width that fit in `width`. */
const fit = (width: number) =>
  Math.max(1, Math.floor((width + COLUMN_GAP) / (NODE_MIN + COLUMN_GAP)))

/**
 * How many columns a graph of `depth` columns takes in `width`. A graph takes
 * one column for each depth, so its nodes fill the width. A graph with more
 * columns than fit wraps to a second row.
 */
export function columnCount(
  width: number,
  depth: number,
): { columns: number; wrapped: boolean } {
  const want = Math.max(depth, 1)
  const columns = Math.min(want, fit(width))
  if (columns >= depth) return { columns, wrapped: false }
  return { columns: Math.min(want, fit(width - 2 * WRAP_PAD)), wrapped: true }
}

/**
 * The runs that work on a ticket now. Each one shows as the node of its
 * ticket, so the Activity list leaves it out.
 */
export function ticketRunIds(data: TicketsData): Set<string> {
  const ids = new Set<string>()
  for (const list of data.approved) {
    for (const t of list.tickets) {
      const run = t.claim?.state === "running" ? t.claim.attempts.at(-1) : null
      if (run) ids.add(run.run.id)
    }
  }
  return ids
}
