import * as React from "react"

import { MarkdownText } from "@/components/ai/markdown"
import { cn } from "@/lib/utils"

// The few fields of a HTML syntax tree node that the marks read. The types
// of the tree come with streamdown, but not as a dependency of the app.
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

const changeMarks = cn(
  "[&_a]:text-link",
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
    <div
      data-slot="markdown-view"
      className={cn("text-sm leading-6 text-foreground", className)}
    >
      <MarkdownText
        static
        breaks={false}
        text={text}
        rehypePlugins={rehypePlugins}
        className={changeMarks}
      />
    </div>
  )
}
