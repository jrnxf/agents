// The pieces that the parts of the home screen share: the look of a card
// that is a link, the 6px dots, and the pull request mark.
import { cn } from "@/lib/utils"

import type { ApiPullChecks } from "@platform/http/api-types"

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

const pullMarkClass: Record<ApiPullChecks | "none", string> = {
  running: "text-attn-dot",
  failed: "text-destructive",
  conflict: "text-destructive",
  ready: "text-pass",
  unknown: "text-muted-foreground",
  none: "text-muted-foreground",
}

/**
 * The pull request mark of a ticket: the GitHub pull request octicon, colored
 * by its checks. Yellow while a check runs, red when a check failed or the
 * pull request conflicts, green when GitHub can merge it, and grey before the
 * checks are known. Its label names the state, so the color is never the only
 * cue.
 */
export function PullMark({
  checks,
  label,
  className,
}: {
  checks: ApiPullChecks | null | "none"
  label?: string
  className?: string
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        "size-3 flex-none",
        pullMarkClass[checks ?? "none"],
        className,
      )}
    >
      {label && <title>{label}</title>}
      <path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" />
    </svg>
  )
}
