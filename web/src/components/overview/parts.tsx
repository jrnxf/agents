// The pieces that the Agents and the Tickets screens share: the look of a card
// that is a link, the 6px dots, the ticket marks and the pull request mark.
import {
  GitMergeConflict,
  GitPullRequest,
  GitPullRequestCheck,
  GitPullRequestDraft,
  GitX,
} from "@keyline-icons/react"

import { cn } from "@/lib/utils"

import type { ApiPullChecks } from "@platform/http/api-types"

type KeylineIcon = typeof GitPullRequest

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
 * A 6px state dot. The state colors of the agent tiles show only here, on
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
  running: "text-live-dot",
  failed: "text-destructive",
  conflict: "text-destructive",
  ready: "text-pass",
  unknown: "text-muted-foreground",
  none: "text-muted-foreground",
}

// One shape for each state, so the color is never the only cue: a dashed
// pull request while checks run, a branch with an x when one failed, crossed
// branches for a conflict, and a check when GitHub can merge it.
const pullMarkIcon: Record<ApiPullChecks | "none", KeylineIcon> = {
  running: GitPullRequestDraft,
  failed: GitX,
  conflict: GitMergeConflict,
  ready: GitPullRequestCheck,
  unknown: GitPullRequest,
  none: GitPullRequest,
}

/**
 * The pull request mark of a ticket, with its shape and color from its
 * checks: blue while a check runs, red when a check failed or the pull
 * request conflicts, green when GitHub can merge it, and grey before the
 * checks are known. With a label it is an image for a screen reader.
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
  const Icon = pullMarkIcon[checks ?? "none"]
  return (
    <Icon
      // 2.4 on the 24 grid draws 1.2px at 12px, the stroke of a ticket ring.
      strokeWidth={2.4}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        "size-3 flex-none",
        pullMarkClass[checks ?? "none"],
        className,
      )}
    />
  )
}

export type TicketMarkKind = "ready" | "blocked" | "queued" | "running" | "attn"

const ticketMarkClass: Record<TicketMarkKind, string> = {
  ready: "text-foreground",
  blocked: "text-muted-foreground",
  queued: "text-live-dot",
  running: "text-live-dot",
  attn: "text-attn-dot",
}

/**
 * The mark of a ticket on the Tickets screen, a 12px ring: empty when the agent
 * can start it, dashed while it waits on another ticket, blue when it waits
 * for a run slot, half full of blue while it runs, and full yellow when it
 * needs the owner. With a label it is an image for a screen reader.
 */
export function TicketMark({
  kind,
  label,
  className,
}: {
  kind: TicketMarkKind
  label?: string
  className?: string
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn("size-3 flex-none", ticketMarkClass[kind], className)}
    >
      {label && <title>{label}</title>}
      <circle
        cx="8"
        cy="8"
        r="5.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeDasharray={kind === "blocked" ? "2.2 2.1" : undefined}
      />
      {kind === "running" && (
        <path d="M8 4.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" />
      )}
      {kind === "attn" && <circle cx="8" cy="8" r="3.5" fill="currentColor" />}
    </svg>
  )
}
