import Markdown, { type Components, type Options } from "react-markdown"
import remarkGfm from "remark-gfm"

import { cn } from "@/lib/utils"

// The text comes from an agent, so the page loads nothing from it: an image
// shows its text, and a link opens in a new tab with no referrer. Raw HTML
// in the text stays text, as react-markdown has no rehype-raw here.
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

/** The look of rendered Markdown. The caller sets the size of the text. */
export const markdownProse = cn(
  "wrap-break-word text-foreground",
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

/**
 * Markdown text from an agent, rendered with GitHub's extensions (tables,
 * task lists, strikethrough). It loads nothing and renders no raw HTML.
 */
export function MarkdownText({
  text,
  rehypePlugins,
}: {
  text: string
  rehypePlugins?: Options["rehypePlugins"]
}) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {text}
    </Markdown>
  )
}
