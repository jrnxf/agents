import { markHue, markLetters } from "@/api/sidebar-view"
import { cn } from "@/lib/utils"

import type * as React from "react"

/**
 * The mark of a repository, or of an agent with no repository: two letters
 * on a color from a hash of the name. The browser draws it, so it needs no
 * request. The box is a fixed 16px, so an image can take its place later
 * with no layout shift.
 */
export function RepoMark({
  name,
  className,
}: {
  name: string
  className?: string
}) {
  return (
    <span
      aria-hidden
      data-slot="repo-mark"
      style={{ "--mark-hue": markHue(name) } as React.CSSProperties}
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center repo-mark font-mono leading-none font-semibold tracking-tight",
        className,
      )}
    >
      {markLetters(name)}
    </span>
  )
}
