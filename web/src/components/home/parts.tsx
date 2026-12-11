// The pieces that the parts of the home screen share: the look of a card
// that is a link, and the 6px dots.
import { cn } from "@/lib/utils"

/**
 * A card that is a link: the border goes one step up on hover, the card
 * gives a little on press, and a ring shows the focus. Only the border color
 * and the scale move.
 */
export const cardLink =
  "rounded-lg border bg-card outline-none [transition:border-color_150ms_ease,transform_160ms_cubic-bezier(0.23,1,0.32,1)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-[0.99] pointer-fine:hover:border-border-strong"

/** The label of a section. Its text starts 8px in, on the text edge of the rows under it. */
export const sectionLabel = "px-2"

export type DotKind =
  | "pass"
  | "warn"
  | "fail"
  | "live"
  | "solid"
  | "grey"
  | "ring"
  | "queued"

const dotClass: Record<DotKind, string> = {
  pass: "bg-pass-fill",
  warn: "bg-attn-dot",
  fail: "bg-destructive",
  live: "",
  solid: "bg-foreground",
  grey: "bg-muted-foreground",
  ring: "border border-muted-foreground",
  queued: "border border-live-dot",
}

/**
 * A 6px state dot. The state colors of the home screen show only here, on
 * the bars of a tile and on the count of failed runs. With a label it is an
 * image for a screen reader. With none, the text beside it says the state.
 */
export function Dot({
  kind,
  label,
  className,
}: {
  kind: DotKind
  label?: string
  className?: string
}) {
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        kind === "live"
          ? "pulse-dot"
          : "inline-block size-1.5 flex-none rounded-full",
        dotClass[kind],
        className,
      )}
    />
  )
}
