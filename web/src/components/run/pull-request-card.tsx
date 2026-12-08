import {
  ArrowRightIcon,
  CircleCheckIcon,
  FileDiffIcon,
  GitPullRequestIcon,
} from "lucide-react"
import * as React from "react"

import { useRunControls } from "./controls"
import { Counts } from "@/components/review/parts"
import { useReview } from "@/components/review/review-state"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { StepApproval } from "@jrnxf/agents/chat/client"

import type { AnchorRef } from "@/components/chat/anchors"
import type { HostApprovalCard } from "@/components/chat/approval-card"

/** The paragraphs of a pull request body: blocks between blank lines. */
function paragraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter((part) => part !== "")
}

/** The body of a pull request: its first paragraph in two lines, and the rest on a click. */
function PullRequestBody({ text }: { text: string }) {
  const [open, setOpen] = React.useState(false)
  const [clamped, setClamped] = React.useState(false)
  const first = React.useRef<HTMLParagraphElement>(null)
  const id = React.useId()
  const parts = paragraphs(text)
  React.useLayoutEffect(() => {
    const node = first.current
    if (node === null || open) return
    const measure = () => setClamped(node.scrollHeight > node.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [open])
  if (parts.length === 0) return null
  const more = parts.length > 1 || clamped
  return (
    <div className="mt-1">
      <div
        id={id}
        className="flex flex-col gap-2 text-ui leading-5 wrap-break-word whitespace-pre-line text-muted-foreground"
      >
        {(open ? parts : parts.slice(0, 1)).map((part, index) => (
          <p
            key={index}
            ref={index === 0 ? first : undefined}
            className={cn(!open && "line-clamp-2")}
          >
            {part}
          </p>
        ))}
      </div>
      {(more || open) && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={id}
          className="mt-1 rounded-sm text-xs font-medium text-foreground/80 transition-colors duration-150 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  )
}

/**
 * The card of a call that opens a pull request: where it goes, its title,
 * its branches and its body, with the changed files one click away.
 */
function PullRequestCard({
  approval,
  pullRequest,
  anchorRef,
}: {
  approval: StepApproval
  pullRequest: NonNullable<StepApproval["pullRequest"]>
  anchorRef?: AnchorRef
}) {
  const controls = useRunControls()
  const review = useReview()
  const { id, state, changes } = approval
  const denied = state === "denied"
  const busy = id === null || controls.answering !== null
  const seen =
    id === null || changes === null ? 0 : review.marks(id).viewed.size
  const reviewing = id !== null && review.open === id
  return (
    <div
      data-slot="approval-card"
      data-approval-card
      data-approval-state={state}
      className="overflow-hidden rounded-xl border bg-card shadow-xs"
    >
      <div className="flex flex-col gap-2 px-4 pt-3.5 pb-4">
        <p className="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
          <GitPullRequestIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="shrink-0">
            {pullRequest.number === null
              ? "Pull request to"
              : `Update to pull request #${pullRequest.number} in`}
          </span>
          <span className="truncate font-medium text-foreground">
            {pullRequest.repository}
          </span>
        </p>
        <h3 className="text-base leading-snug font-medium text-pretty wrap-break-word">
          {pullRequest.title}
        </h3>
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <code className="min-w-0 truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs leading-4 text-foreground">
            {pullRequest.head}
          </code>
          {pullRequest.base !== null && (
            <>
              <ArrowRightIcon aria-label="into" className="size-3 shrink-0" />
              <code className="max-w-[40%] shrink-0 truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs leading-4 text-foreground">
                {pullRequest.base}
              </code>
            </>
          )}
        </div>
        {pullRequest.body.trim() !== "" && (
          <PullRequestBody text={pullRequest.body} />
        )}
      </div>
      <div
        ref={state === "pending" ? anchorRef : undefined}
        data-slot={state === "pending" ? "approval-actions" : "approval-answer"}
        className="flex items-center gap-2 border-t bg-subtle px-3.5 py-2.5"
      >
        {changes !== null && changes.files > 0 && id !== null && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => review.setOpen(id)}
            aria-pressed={reviewing}
            className="min-w-0"
          >
            <FileDiffIcon />
            <span className="truncate">
              {changes.files} {changes.files === 1 ? "file" : "files"}
            </span>
            <Counts
              added={changes.added}
              removed={changes.removed}
              className="text-xs"
            />
          </Button>
        )}
        {changes !== null && seen > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground num max-sm:hidden">
            {seen === changes.files && (
              <CircleCheckIcon aria-hidden className="size-3.5 text-pass" />
            )}
            {seen} of {changes.files} viewed
          </span>
        )}
        <span className="flex-1" />
        {state === "pending" ? (
          <>
            <Button
              size="sm"
              variant="outline"
              className="shrink-0"
              disabled={busy}
              onClick={() => id !== null && controls.answer(id, "deny")}
            >
              Deny
            </Button>
            <Button
              size="sm"
              className="shrink-0"
              disabled={busy}
              onClick={() => id !== null && controls.answer(id, "approve")}
            >
              Approve
            </Button>
          </>
        ) : (
          <span className="min-w-0 text-right text-xs leading-5 text-muted-foreground">
            <span className="font-medium text-foreground">
              {denied ? "You denied this call." : "You approved this call."}
            </span>
            {approval.note && (
              <span className="block wrap-break-word whitespace-pre-wrap">
                Your note: "{approval.note}"
              </span>
            )}
          </span>
        )}
      </div>
    </div>
  )
}

/** The card for the approvals that open or update a pull request. */
export const PULL_REQUEST_CARD: HostApprovalCard = {
  shows: (approval) => approval.pullRequest != null,
  Card({ approval, anchorRef }) {
    if (approval.pullRequest == null) return null
    return (
      <PullRequestCard
        approval={approval}
        pullRequest={approval.pullRequest}
        anchorRef={anchorRef}
      />
    )
  },
}
