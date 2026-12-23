// The words of the latest event of a summary (protocol spec 5.17). The
// source sends a kind and its values, and the app words it with the words
// of the step lines of the thread view, so a row and its thread never
// differ, and a change of words needs no new runner.
import { knownLatestEvent, type SummaryLatestEvent } from "../protocol"
import { BOLD_MARK, LINE_MARK } from "../protocol/title"
import { cutTurnLine } from "./owner-label"
import { commandLine } from "./steps"

/** A link or an image of markdown: `[text](url)` or `![text](url)`. */
const LINK_MARK = /!?\[([^\]]*)\]\([^)]*\)/g

/**
 * A line of text without its inline markdown marks, as the message list of
 * a chat app shows a preview: the marks of `firstLine`, code spans, links
 * and strikes.
 */
function plainLine(text: string): string {
  return text
    .replace(LINE_MARK, "")
    .replace(LINK_MARK, "$1")
    .replace(BOLD_MARK, "")
    .replace(/`+/g, "")
    .replace(/~~/g, "")
    .trim()
}

/** The line of a call: the tool, then its argument as the step line shows it. */
function callLine(tool: string, arg: string | null): string {
  if (arg === null) return tool
  return `${tool} ${tool === "Bash" ? commandLine(arg) : arg}`
}

/** The line of a `result`, as the end of a turn reads in the thread. */
function resultLine(status: string, subtype: string): string {
  const cut = cutTurnLine(subtype)
  if (cut !== null) return cut
  if (status === "success") return "Done"
  if (status === "deferred") return "Waits for you"
  return "Failed"
}

/**
 * The latest event of a summary as one line, or "" for none and for a kind
 * that this app does not know (spec 5.17): the row then shows its title.
 */
export function latestLineOf(
  event: SummaryLatestEvent | null | undefined,
): string {
  const latest = knownLatestEvent(event)
  if (latest === null) return ""
  switch (latest.kind) {
    case "message":
    case "text":
    case "question":
      return plainLine(latest.text)
    case "tool":
      return callLine(latest.tool, latest.arg)
    case "approval":
      return `Asks to run ${callLine(latest.tool, latest.arg)}`
    case "result":
      return resultLine(latest.status, latest.subtype)
  }
}
