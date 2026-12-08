import * as React from "react"
import Markdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"

import { cn } from "@/lib/utils"

// The few fields of a HTML syntax tree node that the marks read. The types
// of the tree come with react-markdown, but not as a dependency of the app.
type Position = { start: { line: number }; end: { line: number } }
type Node = {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  position?: Position
  children?: Node[]
}

function covers(position: Position | undefined, lines: ReadonlySet<number>) {
  if (position === undefined) return false
  for (let line = position.start.line; line <= position.end.line; line += 1) {
    if (lines.has(line)) return true
  }
  return false
}

function markRows(node: Node, added: ReadonlySet<number>) {
  for (const child of node.children ?? []) {
    if (child.type !== "element") continue
    if (child.tagName === "tr") {
      if (child.position !== undefined && added.has(child.position.start.line))
        child.properties = { ...child.properties, dataAdded: true }
    } else markRows(child, added)
  }
}

/**
 * A rehype plugin that marks the blocks of the page that hold an added
 * line: a block gets `data-changed`, and a table marks its added rows with
 * `data-added` instead.
 */
function markChanges(added: ReadonlySet<number>) {
  return () => (tree: Node) => {
    for (const child of tree.children ?? []) {
      if (child.type !== "element") continue
      if (child.tagName === "table") markRows(child, added)
      else if (covers(child.position, added))
        child.properties = { ...child.properties, dataChanged: true }
    }
  }
}

// The file comes from the agent, so the page loads nothing from it: an image
// shows its text, and a link opens in a new tab with no referrer.
const components: Components = {
  img: ({ alt }) => (
    <span className="rounded-sm bg-muted px-1 py-0.5 text-xs text-muted-foreground">
      {alt ? `Image: ${alt}` : "Image"}
    </span>
  ),
  // A wide table scrolls on its own, so the page does not scroll sideways.
  table: ({ node: _node, ...props }) => (
    <div className="my-3 overflow-x-auto">
      <table {...props} />
    </div>
  ),
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
}

const prose = cn(
  "text-sm leading-6 wrap-break-word text-foreground",
  "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
  "[&_h1]:mt-6 [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight",
  "[&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold",
  "[&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-sm [&_h3]:font-semibold",
  "[&_li]:my-1 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-3 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-5",
  "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
  "[&_hr]:my-6",
  "[&_a]:text-link [&_a]:underline [&_a]:underline-offset-3",
  "[&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-ui",
  "[&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:bg-subtle [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-xs [&_pre]:leading-5",
  "[&_table]:w-full [&_table]:border-collapse [&_table]:text-ui",
  "[&_th]:border-b [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted-foreground",
  "[&_td]:border-b [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top",
  // The marks of the change: a green bar at a changed block, and a green
  // row in a table.
  "[&>[data-changed]]:-ml-3 [&>[data-changed]]:border-l-3 [&>[data-changed]]:border-pass-fill [&>[data-changed]]:pl-2.25",
  "[&_tr[data-added]]:bg-pass-fill/10 [&_tr[data-added]>*:first-child]:border-l-3 [&_tr[data-added]>*:first-child]:border-l-pass-fill",
)

/**
 * The new text of a Markdown file, rendered. With `added`, the blocks that
 * hold an added line carry a mark.
 */
export function MarkdownView({
  text,
  added,
  className,
}: {
  text: string
  /** The added lines of the file. Null for a new file, which marks nothing. */
  added: ReadonlySet<number> | null
  className?: string
}) {
  const rehypePlugins = React.useMemo(
    () => (added === null || added.size === 0 ? [] : [markChanges(added)]),
    [added],
  )
  return (
    <div data-slot="markdown-view" className={cn(prose, className)}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {text}
      </Markdown>
    </div>
  )
}
