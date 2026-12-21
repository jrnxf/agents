import { LINK_SCHEME } from "@jrnxf/agents/chat/protocol"
import { Link } from "@tanstack/react-router"
import { MessageSquareIcon } from "lucide-react"

import { cn } from "@/lib/utils"

export type Reference = { id: string; title: string }

export const chipClass =
  "inline-flex h-5.5 max-w-full items-center gap-1 rounded-md border bg-muted px-1.5 align-middle text-ui leading-5 whitespace-nowrap text-foreground hover:bg-accent"

export function chipTitle(title: string) {
  return (
    Array.from(title.replace(/\s+/gu, " ").trim()).slice(0, 120).join("") ||
    "New thread"
  )
}

const prefix = `${LINK_SCHEME}://threads/`
const idPattern = "[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}"
const markdown = new RegExp(
  String.raw`(?<!!)\[((?:[^\[\]\\\r\n]|\\.)+)\]\(${prefix}(${idPattern})\)`,
  "g",
)

export function linkText({ id, title }: Reference) {
  return `[${title.replace(/[\\[\]]/g, "\\$&")}](${prefix}${id})`
}

// Only our links are markup. Code, emphasis and other URLs stay literal.
export function parts(text: string): (string | Reference)[] {
  const result: (string | Reference)[] = []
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

// Copy link uses the app scheme on desktop and this origin in the browser.
export function pastedText(text: string, titles: ReadonlyMap<string, string>) {
  const origin = location.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const url = new RegExp(
    String.raw`(^|[\s(])(?:${prefix}|${origin}/threads/)(${idPattern})(?![\w/?#-])`,
    "g",
  )
  return text.replace(
    url,
    (whole: string, before: string, id: string, offset: number) => {
      if (before === "(" && text[offset - 1] === "]") return whole
      const title = titles.get(id)
      return title === undefined ? whole : before + linkText({ id, title })
    },
  )
}

export function ThreadMessage({ text }: { text: string }) {
  return parts(text).map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      <Link
        key={index}
        to="/threads/$threadId"
        params={{ threadId: part.id }}
        className={cn(chipClass, "bg-background")}
      >
        <MessageSquareIcon className="size-3 shrink-0 text-muted-foreground" />
        <span className="truncate">{chipTitle(part.title)}</span>
      </Link>
    ),
  )
}
