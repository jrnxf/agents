// Code that the tools of the GitHub and Cloudflare module share.

// The terminal control codes: an escape sequence as a whole (a title or a link,
// a color or a cursor move, any other), then each control character but newline
// and tab.
const controlCodes =
  // eslint-disable-next-line no-control-regex
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g

/** A log text as a person sees it, with no color, link or cursor codes. */
export function withoutControlCodes(text: string): string {
  return text.replace(controlCodes, "")
}
