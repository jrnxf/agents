import * as React from "react"
import {
  Block,
  type BlockProps,
  type Components,
  parseMarkdownIntoBlocks,
  Streamdown,
  type StreamdownProps,
} from "streamdown"

import { cn } from "@/lib/utils"

type Plugins = NonNullable<StreamdownProps["rehypePlugins"]>

// The text comes from an agent, so the page loads nothing from it: an image
// shows its text, and a link opens in a new tab with no referrer. Raw HTML
// in the text stays text: with no rehype-raw in the plugins, streamdown
// turns it into text.
//
// Each element streamdown styles itself is a plain element here. Its own
// elements add copy and download buttons, a Shiki code view, Mermaid and a
// link dialog, and they need its Tailwind classes. The app keeps its own
// look (markdownProse) instead.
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
    <a href={safeHref(href)} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  blockquote: "blockquote",
  code: "code",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
  hr: "hr",
  li: "li",
  ol: "ol",
  p: "p",
  pre: "pre",
  section: "section",
  strong: "strong",
  sub: "sub",
  sup: "sup",
  tbody: "tbody",
  td: "td",
  th: "th",
  thead: "thead",
  tr: "tr",
  ul: "ul",
}

// Streamdown's default rehype plugins are rehype-raw, rehype-sanitize and
// rehype-harden. Raw HTML must stay text, so rehype-raw is out. Sanitize and
// harden are out too: they drop the source lines that the review marks read,
// and with no raw HTML the tree holds only Markdown elements. The link
// component checks the address instead.
const none: Plugins = []

// The schemes a link may use. Streamdown's urlTransform passes every address
// through, unlike the one of react-markdown, so a javascript: link must stop
// here. The URL parser reads the scheme as the browser does: it drops a tab
// or a newline inside it. An address with no scheme (a path or #anchor)
// takes the scheme of the base.
const safeSchemes = new Set(["http:", "https:", "mailto:"])
function safeHref(href: string | undefined) {
  if (href === undefined || !URL.canParse(href, "https://base.invalid/")) {
    return undefined
  }
  const { protocol } = new URL(href, "https://base.invalid/")
  return safeSchemes.has(protocol) ? href : undefined
}

// The link above opens the page itself, so streamdown's link dialog is off.
const noLinkDialog = { enabled: false }

// The look of rendered Markdown. The caller sets the size and the color of
// the text.
const markdownProse = cn(
  // Streamdown puts space between its blocks. The margins below do that.
  "space-y-0 wrap-break-word",
  "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
  "[&_h1]:mt-6 [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight",
  "[&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold",
  "[&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-sm [&_h3]:font-semibold",
  "[&_li]:my-1 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-3 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-5",
  "[&_li>ol]:my-1 [&_li>ul]:my-1",
  "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
  "[&_hr]:my-6",
  "[&_a]:underline [&_a]:underline-offset-3",
  "[&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-ui",
  "[&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:bg-subtle [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-xs [&_pre]:leading-5",
  "[&_table]:w-full [&_table]:border-collapse [&_table]:text-ui",
  "[&_th]:border-b [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted-foreground",
  "[&_td]:border-b [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top",
)

// The few fields of a HTML syntax tree node that the caret reads.
type Node = {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: Node[]
}

// Elements that hold no text, so the caret goes after them, not in them.
const voids = new Set(["br", "hr", "img", "input"])

/**
 * A rehype plugin that puts the caret at the end of the last text: in the
 * last item of a list, the last cell of a table or the last line of code.
 */
function caretAtEnd() {
  return (tree: Node) => {
    let parent = tree
    for (;;) {
      const last = (parent.children ?? []).findLast(
        (child) => !(child.type === "text" && child.value?.trim() === ""),
      )
      if (last?.type !== "element" || voids.has(last.tagName ?? "")) break
      parent = last
    }
    parent.children = [
      ...(parent.children ?? []),
      {
        type: "element",
        tagName: "span",
        properties: { className: ["caret"], dataSlot: "caret" },
        children: [],
      },
    ]
  }
}

// The plugins of the last block, with the caret. One array for each list
// of plugins, so a block that streamdown memoizes keeps its plugins.
const withCaret = new WeakMap<Plugins, Plugins>()
function caretPlugins(plugins: Plugins): Plugins {
  let found = withCaret.get(plugins)
  if (found === undefined) {
    found = [...plugins, caretAtEnd]
    withCaret.set(plugins, found)
  }
  return found
}

// Streamdown parses the text into blocks and renders each block on its own,
// so a rehype plugin sees one block. The caret goes in the last block only:
// the parse writes the count of blocks here, and the block reads it.
const BlockCount = React.createContext<{ current: number } | null>(null)

function CaretBlock(props: BlockProps) {
  const count = React.useContext(BlockCount)
  const last = count !== null && props.index === count.current - 1
  const plugins = props.rehypePlugins ?? none
  return (
    <Block {...props} rehypePlugins={last ? caretPlugins(plugins) : plugins} />
  )
}

/**
 * Markdown text from an agent, rendered with GitHub's extensions (tables,
 * task lists, strikethrough). It loads nothing and renders no raw HTML.
 *
 * While `streaming`, streamdown closes the Markdown that is not finished
 * yet (an open `**`, a code fence or a link), so the text does not show
 * raw and then change, and a caret blinks at the end of the text.
 */
export function MarkdownText({
  text,
  streaming = false,
  static: whole = false,
  rehypePlugins,
  className,
}: {
  text: string
  streaming?: boolean
  /**
   * Renders the text as one tree, not one tree for each block, so a rehype
   * plugin sees the whole text and its line numbers.
   */
  static?: boolean
  rehypePlugins?: Plugins
  className?: string
}) {
  const count = React.useRef(0)
  const parse = React.useCallback((markdown: string) => {
    const blocks = parseMarkdownIntoBlocks(markdown)
    count.current = blocks.length
    return blocks
  }, [])
  return (
    <BlockCount.Provider value={streaming ? count : null}>
      <Streamdown
        mode={whole ? "static" : "streaming"}
        parseIncompleteMarkdown={streaming}
        parseMarkdownIntoBlocksFn={parse}
        BlockComponent={CaretBlock}
        rehypePlugins={rehypePlugins ?? none}
        components={components}
        controls={false}
        linkSafety={noLinkDialog}
        className={cn(markdownProse, className)}
      >
        {text}
      </Streamdown>
      {/* No text yet, so no block holds the caret. */}
      {streaming && text.trim() === "" && (
        <span className="caret" data-slot="caret" />
      )}
    </BlockCount.Provider>
  )
}
