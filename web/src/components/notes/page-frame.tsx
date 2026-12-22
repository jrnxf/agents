// The page frame of an agent page (notes spec, section 5.5, and issue 06).
// The frame gets `allow-scripts` and never `allow-same-origin`, so it keeps
// an opaque origin: no script in it has the storage, the cookies or the
// window of the app. The page layer and the app talk only by `postMessage`.
// The document of the frame (page-document.ts) lets only the page layer run.

import { useMemo } from "react"

import { AGENT_FRAME_SANDBOX } from "../../../../desktop/contract"
import { PAGE_LAYER_PATH, pageDocument } from "./page-document"
import { cn } from "@/lib/utils"

import type React from "react"

/** One agent page in its frame. `className` sizes the frame. */
export function PageFrame({
  html,
  title,
  className,
}: {
  /** The HTML of the agent page, as the runner serves it. */
  html: string
  /** The name of the frame, for a screen reader. */
  title: string
  className?: string
}): React.ReactElement {
  // A new nonce for each new page. The frame loads its document again only
  // when the page changes.
  const srcDoc = useMemo(
    () => pageDocument(html, new URL(PAGE_LAYER_PATH, location.origin).href),
    [html],
  )
  return (
    <iframe
      className={cn("rounded-md border bg-background", className)}
      sandbox={AGENT_FRAME_SANDBOX}
      srcDoc={srcDoc}
      title={title}
    />
  )
}
