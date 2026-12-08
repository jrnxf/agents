import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * Text with a light that moves across it, for a live state. It uses the
 * `shimmer` utility of shadcn, which stops for reduced motion.
 */
export function Shimmer({
  children,
  as: Component = "span",
  className,
  duration = 2,
  strong = false,
}: {
  children: React.ReactNode
  as?: React.ElementType
  className?: string
  /** Seconds for one pass of the light. */
  duration?: number
  /**
   * Custom: the light is the full text color, not a faint tint of the text.
   * It shows on muted text, where the faint light is near to invisible.
   */
  strong?: boolean
}) {
  return (
    <Component
      data-slot="shimmer"
      className={cn("shimmer", className)}
      style={
        {
          "--shimmer-duration": `${duration * 1000}ms`,
          ...(strong && { "--shimmer-color": "var(--color-foreground)" }),
        } as React.CSSProperties
      }
    >
      {children}
    </Component>
  )
}
