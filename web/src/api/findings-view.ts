// The Known issues screen (findings spec 5.8): the filters, the order and
// the words of each finding and each sighting. The screen loads all
// findings once and filters here, so a change of filter shows at once and
// each filter can count its findings.

import { ago } from "./tickets-view"

import type {
  ApiFinding,
  ApiFindingSighting,
  ApiFindingState,
} from "@platform/http/api-types"

/** The state views of the screen. `active` is open and known: the default. */
export type FindingView = "active" | ApiFindingState | "all"

export const findingViews: { view: FindingView; label: string }[] = [
  { view: "active", label: "Open and known" },
  { view: "open", label: "Open" },
  { view: "known", label: "Known" },
  { view: "fixed", label: "Fixed" },
  { view: "all", label: "All" },
]

const statesOfView: Record<FindingView, readonly ApiFindingState[]> = {
  active: ["open", "known"],
  open: ["open"],
  known: ["known"],
  fixed: ["fixed"],
  all: ["open", "known", "fixed"],
}

/** The value of the repository filter for a finding of no repository. */
export const NO_REPOSITORY = "none"

export type FindingFilter = {
  view: FindingView
  /** One kind, or null for all. */
  kind: string | null
  /** "owner/name", NO_REPOSITORY, or null for all. */
  repository: string | null
}

export const defaultFindingFilter: FindingFilter = {
  view: "active",
  kind: null,
  repository: null,
}

/**
 * The search of the screen URL: the filter, and the finding of the open
 * panel. A value it does not know falls back to the default.
 */
export type FindingSearch = {
  view?: Exclude<FindingView, "active">
  kind?: string
  repository?: string
  finding?: string
}

export function parseFindingSearch(
  search: Record<string, unknown>,
): FindingSearch {
  const parsed: FindingSearch = {}
  const view = findingViews.find((item) => item.view === search.view)?.view
  if (view !== undefined && view !== "active") parsed.view = view
  for (const key of ["kind", "repository", "finding"] as const) {
    const value = search[key]
    if (typeof value === "string" && value !== "") parsed[key] = value
  }
  return parsed
}

export function filterOfSearch(search: FindingSearch): FindingFilter {
  return {
    view: search.view ?? "active",
    kind: search.kind ?? null,
    repository: search.repository ?? null,
  }
}

const stateRank: Record<ApiFindingState, number> = {
  open: 0,
  known: 1,
  fixed: 2,
}

/**
 * Open first, then known, then fixed (spec 5.8). In each state the newest
 * sighting first, then the id, so the order holds between two reads.
 */
export function compareFindings(a: ApiFinding, b: ApiFinding): number {
  return (
    stateRank[a.state] - stateRank[b.state] ||
    Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt) ||
    a.id.localeCompare(b.id)
  )
}

function matches(
  finding: ApiFinding,
  filter: Omit<FindingFilter, "view">,
): boolean {
  if (filter.kind !== null && finding.kind !== filter.kind) return false
  if (filter.repository === null) return true
  return filter.repository === NO_REPOSITORY
    ? finding.repository === null
    : finding.repository === filter.repository
}

/** "seen once", "seen 4 times". */
export function seenWords(count: number): string {
  return count === 1 ? "seen once" : `seen ${count} times`
}

export const stateLabel: Record<ApiFindingState, string> = {
  open: "Open",
  known: "Known",
  fixed: "Fixed",
}

/** The words of a link: "PR #12", "Issue #301", or the host. */
export function linkLabel(url: string): string {
  const github =
    /^https:\/\/github\.com\/[^/]+\/[^/]+\/(pull|issues)\/(\d+)/.exec(url)
  if (github) return `${github[1] === "pull" ? "PR" : "Issue"} #${github[2]}`
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export type FindingRow = {
  id: string
  title: string
  kind: string
  repository: string | null
  state: ApiFindingState
  /** "seen 4 times". */
  seen: string
  /** "3d ago". */
  firstSeen: string
  lastSeen: string
  note: string | null
  link: { url: string; label: string } | null
  offer: ApiFinding["offer"]
}

export type FindingGroup = {
  state: ApiFindingState
  label: string
  rows: FindingRow[]
}

export function findingRow(finding: ApiFinding, nowMs: number): FindingRow {
  return {
    id: finding.id,
    title: finding.title,
    kind: finding.kind,
    repository: finding.repository,
    state: finding.state,
    seen: seenWords(finding.count),
    firstSeen: ago(finding.firstSeenAt, nowMs),
    lastSeen: ago(finding.lastSeenAt, nowMs),
    note: finding.stateNote,
    link:
      finding.link === null
        ? null
        : { url: finding.link, label: linkLabel(finding.link) },
    offer: finding.offer,
  }
}

/**
 * The findings of a filter, in groups of one state each, in the order of
 * spec 5.8. A state with no finding has no group.
 */
export function findingGroups(
  findings: readonly ApiFinding[],
  filter: FindingFilter,
  nowMs: number,
): FindingGroup[] {
  const states = statesOfView[filter.view]
  const shown = findings
    .filter((finding) => states.includes(finding.state))
    .filter((finding) => matches(finding, filter))
    .toSorted(compareFindings)
  const groups: FindingGroup[] = []
  for (const finding of shown) {
    let group = groups.at(-1)
    if (group?.state !== finding.state) {
      group = {
        state: finding.state,
        label: stateLabel[finding.state],
        rows: [],
      }
      groups.push(group)
    }
    group.rows.push(findingRow(finding, nowMs))
  }
  return groups
}

export type FilterOption = { value: string; label: string; count: number }

function countOf(values: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return counts
}

function optionsOf(
  counts: Map<string, number>,
  label: (value: string) => string,
): FilterOption[] {
  return [...counts]
    .map(([value, n]) => ({ value, label: label(value), count: n }))
    .toSorted((a, b) => a.label.localeCompare(b.label))
}

/**
 * The kinds and the repositories that the findings of the view hold, each
 * with its count, by name. The view counts with the other filter, so a pick
 * never offers a value that shows nothing.
 */
export function filterOptions(
  findings: readonly ApiFinding[],
  filter: FindingFilter,
): { kinds: FilterOption[]; repositories: FilterOption[] } {
  const states = statesOfView[filter.view]
  const inView = findings.filter((finding) => states.includes(finding.state))
  const kinds = countOf(
    inView
      .filter((finding) => matches(finding, { ...filter, kind: null }))
      .map((finding) => finding.kind),
  )
  const repositories = countOf(
    inView
      .filter((finding) => matches(finding, { ...filter, repository: null }))
      .map((finding) => finding.repository ?? NO_REPOSITORY),
  )
  return {
    kinds: optionsOf(kinds, (value) => value),
    repositories: optionsOf(repositories, (value) =>
      value === NO_REPOSITORY ? "No repository" : value,
    ),
  }
}

/** How many findings each view shows, for the counts of the view tabs. */
export function viewCounts(
  counts: Record<ApiFindingState, number>,
): Record<FindingView, number> {
  return {
    active: counts.open + counts.known,
    open: counts.open,
    known: counts.known,
    fixed: counts.fixed,
    all: counts.open + counts.known + counts.fixed,
  }
}

/** The actions of a finding in a state: each other state, as words. */
export function findingActions(
  state: ApiFindingState,
): { state: ApiFindingState; label: string }[] {
  const all: { state: ApiFindingState; label: string }[] = [
    { state: "known", label: "Mark known" },
    { state: "fixed", label: "Mark fixed" },
    { state: "open", label: "Reopen" },
  ]
  return all.filter((action) => action.state !== state)
}

export type SightingRow = {
  runId: string
  /** "#482", or null when the run is gone. */
  run: string | null
  agentId: string
  seen: string
  outcome: ApiFindingSighting["outcome"]
  /** "First report", "Repeat", "Back after a fix". */
  outcomeLabel: string
  /** The pull request of the sighting, or its page. */
  link: { url: string; label: string } | null
  commit: string | null
  detail: string | null
}

const outcomeLabel: Record<ApiFindingSighting["outcome"], string> = {
  new: "First report",
  repeat: "Repeat",
  reopened: "Back after a fix",
}

/**
 * The sightings of the panel, newest first. A sighting links to its pull
 * request when it names one and the finding has a repository, and to its
 * page otherwise.
 */
export function sightingRows(
  sightings: readonly ApiFindingSighting[],
  repository: string | null,
  nowMs: number,
): SightingRow[] {
  return sightings
    .toSorted((a, b) => Date.parse(b.seenAt) - Date.parse(a.seenAt))
    .map((sighting) => {
      const pull =
        sighting.pullRequest !== null && repository !== null
          ? {
              url: `https://github.com/${repository}/pull/${sighting.pullRequest}`,
              label: `PR #${sighting.pullRequest}`,
            }
          : null
      const page =
        sighting.url === null
          ? null
          : { url: sighting.url, label: linkLabel(sighting.url) }
      return {
        runId: sighting.runId,
        run: sighting.runNumber === null ? null : `#${sighting.runNumber}`,
        agentId: sighting.agentId,
        seen: ago(sighting.seenAt, nowMs),
        outcome: sighting.outcome,
        outcomeLabel: outcomeLabel[sighting.outcome],
        link: pull ?? page,
        commit: sighting.commit?.slice(0, 7) ?? null,
        detail: sighting.detail,
      }
    })
}

/** The line in the rail of Home: "Known issues: 3 open", or null with none. */
export function knownIssuesLine(
  counts: Record<ApiFindingState, number>,
): string | null {
  return counts.open === 0 ? null : `Known issues: ${counts.open} open`
}
