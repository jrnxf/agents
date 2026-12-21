import { LINK_SCHEME } from "./link-scheme"

export type ThreadReference = { id: string; title: string }

export const threadLinkPrefix = `${LINK_SCHEME}://threads/`
export const threadLinkIdPattern =
  "[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}"
const markdown = new RegExp(
  String.raw`(?<!!)\[((?:[^\[\]\\\r\n]|\\.)+)\]\(${threadLinkPrefix}(${threadLinkIdPattern})\)`,
  "g",
)

// Only our links are markup. Code, emphasis and other URLs stay literal.
export function threadReferenceParts(
  text: string,
): (string | ThreadReference)[] {
  const result: (string | ThreadReference)[] = []
  let start = 0
  for (const match of text.matchAll(markdown)) {
    const [, label, id] = match
    if (!label || !id) continue
    if (match.index > start) result.push(text.slice(start, match.index))
    result.push({ id, title: label.replace(/\\([\\[\]])/g, "$1") })
    start = match.index + match[0].length
  }
  if (start < text.length) result.push(text.slice(start))
  return result
}
