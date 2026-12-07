import * as React from "react"

import { Shimmer } from "./shimmer"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

/**
 * "Thinking 4s": the live label while the agent thinks. The light of the
 * shimmer is the full text color, so it shows on muted text in both themes.
 * The seconds count from the first draw, and show from 1s on.
 */
export function ThinkingLabel({ className }: { className?: string }) {
  const [start] = React.useState(() => Date.now())
  const secs = Math.floor((useNow() - start) / 1000)
  return (
    <span data-slot="thinking" className={cn("inline-flex gap-1.5", className)}>
      <Shimmer duration={1.5} strong>
        Thinking
      </Shimmer>
      {secs >= 1 && (
        <span className="text-muted-foreground/70 num">{secs}s</span>
      )}
    </span>
  )
}
