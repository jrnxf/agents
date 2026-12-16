import { useDismissHandoff } from "@/api/queries"
import { HandoffButton } from "@/components/handoff-dialog"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

// The refuse and take buttons of a handoff offer, for the "Needs you" group
// of the thread panel.
import type { WaitingRow } from "@/api/home-view"

type OfferWaitingRow = Extract<WaitingRow, { kind: "offer" }>

export function OfferActions({
  row,
  className,
}: {
  row: OfferWaitingRow
  className?: string
}) {
  const dismiss = useDismissHandoff(row.id)
  return (
    <span className={cn("flex items-center gap-1", className)}>
      <Button
        variant="ghost"
        size="xs"
        disabled={dismiss.isPending}
        onClick={() => dismiss.mutate()}
      >
        Dismiss
      </Button>
      <HandoffButton offer={row.offer} className="h-6 px-2 text-xs" />
    </span>
  )
}
