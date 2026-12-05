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
}: {
  children: React.ReactNode
  as?: React.ElementType
  className?: string
  /** Seconds for one pass of the light. */
  duration?: number
}) {
  return (
    <Component
      data-slot="shimmer"
      className={cn("shimmer", className)}
      style={
        {
          "--shimmer-duration": `${duration * 1000}ms`,
        } as React.CSSProperties
      }
    >
      {children}
    </Component>
  )
}
