import { formatDuration } from "@jrnxf/agents/chat/client"

import { Shimmer } from "./shimmer"
import { useElapsedMs } from "@/hooks/use-elapsed-ms"
import { cn } from "@/lib/utils"

/**
 * "Thinking 4s": the live label while the agent thinks. The light of the
 * shimmer is the full text color, so it shows on muted text in both themes.
 * `since` is a time of the service, so a reload or a new label keeps the
 * count. The count shows from 1s on, and not at all when `since` is null.
 */
export function ThinkingLabel({
  since,
  className,
}: {
  since: number | null
  className?: string
}) {
  const elapsed = useElapsedMs(since)
  const secs = elapsed === null ? 0 : Math.floor(elapsed / 1000)
  return (
    <span data-slot="thinking" className={cn("inline-flex gap-1.5", className)}>
      <Shimmer duration={1.5} strong>
        Thinking
      </Shimmer>
      {secs >= 1 && (
        <span className="text-muted-foreground/70 num">
          {formatDuration(secs)}
        </span>
      )}
    </span>
  )
}

/**
 * When the run last stopped work on a step: the end of its newest step, the
 * end of a wait, or its start. The model thinks from then on.
 */
export function idleSince(view: {
  startedAt: number | null
  steps: readonly {
    startedAt: number | null
    resultAt: number | null
    usageAt: number | null
    durationMs: number | null
  }[]
  waits: readonly { to: number | null }[]
}): number | null {
  const times = [
    view.startedAt,
    ...view.steps.map(
      (s) =>
        s.resultAt ??
        s.usageAt ??
        (s.startedAt !== null && s.durationMs !== null
          ? s.startedAt + s.durationMs
          : s.startedAt),
    ),
    ...view.waits.map((w) => w.to),
  ].filter((t): t is number => t !== null)
  return times.length === 0 ? null : Math.max(...times)
}
