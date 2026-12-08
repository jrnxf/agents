// The review of an approval: the changed files of the call, as the review
// page shows them. The service sends each patch with the whole file as its
// context, so the page can fold the unchanged lines and can also rebuild the
// new text of a Markdown file for the rendered view.

import { parseHunks, type DiffLine } from "@jrnxf/agents/chat/client"

import type { FileChange } from "@platform/http/api-types"

/** The lines that a changed part keeps on each side of it. */
export const CONTEXT_LINES = 3

export type ReviewFile = {
  path: string
  status: FileChange["status"]
  /** Null for a binary file. */
  added: number | null
  removed: number | null
  /** Why the file has no text: a binary file, or one over the size cap. */
  omitted: FileChange["omitted"]
  /** The changed lines with their context, and a gap for each fold. */
  lines: DiffLine[]
  /** The new text of the file, for the rendered view. Null with no patch. */
  text: string | null
  /** The numbers of the lines of the new file that the change added. */
  addedLines: ReadonlySet<number>
}

/**
 * Keeps each changed line and the context lines next to it, and puts a gap
 * where it drops a run of unchanged lines. A note, as "No newline at end of
 * file", stays only with the line that it is about.
 */
export function foldContext(
  lines: readonly DiffLine[],
  context = CONTEXT_LINES,
): DiffLine[] {
  const keep = lines.map(() => false)
  for (const [index, line] of lines.entries()) {
    if (line.kind !== "added" && line.kind !== "removed") continue
    const from = Math.max(0, index - context)
    const to = Math.min(lines.length - 1, index + context)
    for (let at = from; at <= to; at += 1) keep[at] = true
  }
  const out: DiffLine[] = []
  for (const [index, line] of lines.entries()) {
    const kept =
      line.kind === "note"
        ? index > 0 && keep[index - 1] === true
        : line.kind !== "gap" && keep[index] === true
    if (kept) out.push(line)
    else if (out.at(-1)?.kind !== "gap") out.push({ kind: "gap" })
  }
  return out
}

export function reviewFile(change: FileChange): ReviewFile {
  const base = {
    path: change.path,
    status: change.status,
    added: change.added,
    removed: change.removed,
    omitted: change.omitted,
  }
  const hunks =
    change.patch === null || change.patch === ""
      ? null
      : parseHunks(change.patch.split("\n"))
  if (hunks === null) {
    return {
      ...base,
      lines: [],
      // An empty patch is a file with no lines, as an empty new file.
      text: change.patch === "" ? "" : null,
      addedLines: new Set(),
    }
  }
  const addedLines = new Set<number>()
  const rows: string[] = []
  // With the whole file as context there is one changed part. With more
  // than one, the text between them is not here.
  let whole = true
  for (const line of hunks.lines) {
    if (line.kind === "gap" || line.kind === "cut") whole = false
    if (line.kind !== "same" && line.kind !== "added") continue
    rows.push(line.text)
    if (line.kind === "added" && line.line !== null) addedLines.add(line.line)
  }
  return {
    ...base,
    lines: foldContext(hunks.lines),
    text: whole ? rows.join("\n") : null,
    addedLines,
  }
}

export function isMarkdown(path: string): boolean {
  return /\.(?:md|markdown)$/i.test(path)
}

export type FileView = "diff" | "rendered"

/** A new Markdown file reads best rendered: its diff is all green. */
export function defaultView(file: ReviewFile): FileView {
  return isMarkdown(file.path) && file.status === "added" && file.text !== null
    ? "rendered"
    : "diff"
}

/** True when the file can show the rendered view. */
export function canRender(file: ReviewFile): boolean {
  return (
    isMarkdown(file.path) && file.status !== "deleted" && file.text !== null
  )
}
