// The view of the run profile page (run profile spec 3.2): the status line,
// the limits against the approved ones, and each file against its approved
// text. Pure, so the page only draws.

import { parseHunks, type DiffLine } from "@jrnxf/agents/chat/client"
import { createTwoFilesPatch } from "diff"

import type {
  ApiProfileFiles,
  ApiProfileLimits,
  ApiProfileStatus,
  RepositoryProfileResponse,
} from "@platform/http/api-types"

export const statusWords: Record<ApiProfileStatus, string> = {
  approved: "Profile: approved",
  changed: "Profile: changed, awaits approval",
  waits: "Profile: awaits approval",
  removed: "Profile: removed, awaits approval",
  none: "No profile",
}

/** The path of the profile routes of a repository, `owner/name`. */
export function profilePath(repository: string): string {
  const [owner = "", name = ""] = repository.split("/")
  return `/api/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/profile`
}

// What Approve would approve: the hash of the head, or its files when they
// have no hash.
function headContent(profile: RepositoryProfileResponse): string {
  const head = profile.head
  if (head === null) return "none"
  return head.hash ?? JSON.stringify(head.files)
}

/**
 * What the page shows (run profile spec 3.2). A new read with the same head
 * content replaces the shown one, so a new approval or status shows. A new
 * read with other head content does not: the page keeps what the owner
 * reads, and `newer` holds the new read until the owner asks for it.
 * Approve sends the hash of the shown head, so it must wait for that.
 */
export function profileOnPage(
  shown: RepositoryProfileResponse,
  latest: RepositoryProfileResponse,
): {
  profile: RepositoryProfileResponse
  newer: RepositoryProfileResponse | null
} {
  if (
    shown.repository.toLowerCase() !== latest.repository.toLowerCase() ||
    headContent(shown) === headContent(latest)
  ) {
    return { profile: latest, newer: null }
  }
  return { profile: shown, newer: latest }
}

export type LimitRow = {
  key: keyof ApiProfileLimits
  label: string
  value: string
  /** The approved value when it differs, else null. */
  was: string | null
}

const limitLabels: [keyof ApiProfileLimits, string, string][] = [
  ["memoryMb", "Memory", "MB"],
  ["cpus", "Processors", ""],
  ["pids", "Processes", ""],
  ["diskGb", "Disk", "GB"],
  ["commandSec", "Time of one command", "s"],
]

const withUnit = (value: number, unit: string) =>
  unit === "" ? String(value) : unit === "s" ? `${value}s` : `${value} ${unit}`

/** The limits of the head, each with the approved value when it differs. */
export function limitRows(
  head: ApiProfileLimits,
  approved: ApiProfileLimits | null,
): LimitRow[] {
  return limitLabels.map(([key, label, unit]) => ({
    key,
    label,
    value: withUnit(head[key], unit),
    was:
      approved === null || approved[key] === head[key]
        ? null
        : withUnit(approved[key], unit),
  }))
}

export type FileView = {
  /** `.tiller/profile.jsonc`. */
  path: string
  /**
   * `new`: no approved text to compare. `same`: the approved text. `changed`:
   * the lines differ. `removed`: the head has no such file, the approved
   * profile had one.
   */
  state: "new" | "same" | "changed" | "removed"
  /** The full text of the head file, or "" for a removed one. */
  text: string
  /** Every line, with the changed ones marked. Null for `new` and `same`. */
  diff: { lines: DiffLine[]; added: number; removed: number } | null
}

// An end with no line end would add a note line to each side of a diff.
const withLineEnd = (value: string) =>
  value === "" || value.endsWith("\n") ? value : `${value}\n`

/** One file of the head against its approved text, with every line shown. */
export function fileView(
  path: string,
  head: string | null,
  approved: string | null | undefined,
): FileView | null {
  if (head === null && (approved === null || approved === undefined))
    return null
  if (approved === undefined) {
    return { path, state: "new", text: head ?? "", diff: null }
  }
  if (head === approved) {
    return { path, state: "same", text: head ?? "", diff: null }
  }
  const before = withLineEnd(approved ?? "")
  const after = withLineEnd(head ?? "")
  const lines = Math.max(before.split("\n").length, after.split("\n").length)
  const patch = createTwoFilesPatch(path, path, before, after, "", "", {
    context: lines,
  })
  // The rows from the first hunk head on. jsdiff starts with a line of `=`
  // and the two file names.
  const rows = patch.replace(/\n$/, "").split("\n")
  const hunks = parseHunks(
    rows.slice(rows.findIndex((row) => row.startsWith("@@"))),
  )
  return {
    path,
    state: head === null ? "removed" : "changed",
    text: head ?? "",
    diff:
      hunks === null
        ? null
        : { lines: hunks.lines, added: hunks.added, removed: hunks.removed },
  }
}

/**
 * The two files of the head against the approved ones. A profile file of
 * another name compares with the approved one: a rename asks for a new
 * approval, and its text may be the same. With no file on the default
 * branch, the approved files show as removed: runs use them until the
 * owner approves the removal.
 */
export function fileViews(profile: RepositoryProfileResponse): FileView[] {
  const head: ApiProfileFiles | null = profile.head?.files ?? null
  const approved = profile.approved?.files ?? null
  if (profile.status === "removed" && approved !== null) {
    const views = [
      fileView(`.tiller/${approved.fileName}`, null, approved.profile),
      fileView(".tiller/Containerfile", null, approved.containerfile),
    ]
    return views.filter((view): view is FileView => view !== null)
  }
  // `undefined`: nothing approved to compare.
  const before = (value: string | null | undefined) =>
    approved === null ? undefined : value
  const views = [
    head === null
      ? null
      : fileView(
          `.tiller/${head.fileName}`,
          head.profile,
          before(approved?.profile),
        ),
    head === null
      ? null
      : fileView(
          ".tiller/Containerfile",
          head.containerfile,
          before(approved?.containerfile ?? null),
        ),
  ]
  return views.filter((view): view is FileView => view !== null)
}
