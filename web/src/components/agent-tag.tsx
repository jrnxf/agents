import { cn } from "@/lib/utils"

import type * as React from "react"

/**
 * The id of an agent in the mono face, on a tint of its hue (app shape spec
 * 5.2). The hue comes from the agent file, else from a hash of the id.
 */
export function AgentTag({
  agent,
  hue,
  className,
}: {
  agent: string
  hue: number
  className?: string
}) {
  return (
    <span
      data-slot="agent-tag"
      style={{ "--agent-hue": hue } as React.CSSProperties}
      className={cn(
        "inline-flex h-4 min-w-0 items-center truncate rounded-sm px-1 font-mono agent-tag leading-4",
        className,
      )}
    >
      <span className="truncate">{agent}</span>
    </span>
  )
}
