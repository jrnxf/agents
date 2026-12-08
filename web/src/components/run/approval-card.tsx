import {
  ArrowRightIcon,
  CircleCheckIcon,
  FileDiffIcon,
  GitPullRequestIcon,
  ShieldCheckIcon,
  ShieldQuestionIcon,
  ShieldXIcon,
} from "lucide-react"
import * as React from "react"

import { useRunControls } from "./controls"
import { Counts } from "@/components/review/parts"
import { useReview } from "@/components/review/review-state"
import { Button } from "@/components/ui/button"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { cn } from "@/lib/utils"

import type { StepApproval, StreamStep } from "@jrnxf/agents/chat/client"
import type { ApiJson } from "@platform/http/api-types"

import type { AnchorRef } from "./pinned-bar"

function fieldLabel(key: string): string {
  const words = key.replaceAll("_", " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function fieldValue(value: ApiJson): string {
  return typeof value === "string" ? value : JSON.stringify(value)
}

// As many lines of the body as the card shows before "Show more".
const BODY_LINES = 2

/**
 * The start of the body of a call, with a control for the rest. The phone
 * approval screen shows it too, with a larger control.
 */
export function ApprovalBody({
  text,
  toggleClassName,
}: {
  text: string
  toggleClassName?: string
}) {
  const [open, setOpen] = React.useState(false)
  const lines = text.split("\n")
  const more = lines.length - BODY_LINES
  // One hidden line is not worth a control.
  const folds = more > 1
  return (
    <>
      <pre className="font-sans wrap-break-word whitespace-pre-wrap text-foreground">
        {(open || !folds ? lines : lines.slice(0, BODY_LINES)).join("\n")}
      </pre>
      {folds && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className={cn(
            "mt-1 rounded-sm text-xs text-muted-foreground underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
            toggleClassName,
          )}
        >
          {open ? "Show less" : `Show ${more} more lines`}
        </button>
      )}
    </>
  )
}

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

/**
 * AI Elements: Confirmation. An Item outside Trace. The card has the
 * buttons while its call waits, and then the answer of the owner until the
 * run goes on.
 */
export function ApprovalCard({
  step,
  anchorRef,
}: {
  step: StreamStep
  anchorRef?: AnchorRef
}) {
  const controls = useRunControls()
  const approval = step.approval
  if (approval?.pullRequest != null) {
    return (
      <PullRequestCard
        approval={approval}
        pullRequest={approval.pullRequest}
        anchorRef={anchorRef}
      />
    )
  }
  const id = approval?.id ?? null
  const state = approval?.state ?? "pending"
  const denied = state === "denied"
  // The stored approval has the view of the tool. Before it comes, the card
  // shows the raw input.
  const fields =
    id !== null
      ? (approval?.fields ?? []).map((field) => ({
          key: field.label,
          ...field,
        }))
      : Object.entries(approval?.input ?? {}).map(([key, value]) => ({
          key,
          label: fieldLabel(key),
          value: fieldValue(value),
        }))
  const hasFacts =
    fields.length > 0 || Boolean(approval?.body) || Boolean(approval?.reason)
  // One answer is on its way at a time, so a second click cannot race it.
  const busy = id === null || controls.answering !== null
  return (
    <div
      data-slot="approval-card"
      data-approval-card
      data-approval-state={state}
      className="overflow-hidden rounded-xl border bg-card shadow-xs"
    >
      <Item size="sm" className="rounded-none border-0 px-3.5 pt-3 pb-2.5">
        <ItemMedia
          variant="icon"
          className={cn(
            "size-7 rounded-md",
            state === "pending"
              ? "bg-attn-soft text-attn"
              : "bg-muted text-muted-foreground",
          )}
        >
          {state === "pending" ? (
            <ShieldQuestionIcon />
          ) : denied ? (
            <ShieldXIcon />
          ) : (
            <ShieldCheckIcon />
          )}
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{approval?.question ?? "Allow this call?"}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            <span className="font-mono text-ui text-foreground">
              {approval?.toolName ?? step.toolName}
            </span>{" "}
            · {approval?.effect || "The agent asks before it runs this tool."}
          </ItemDescription>
        </ItemContent>
      </Item>
      {hasFacts && (
        <dl className="grid grid-cols-[minmax(3.5rem,max-content)_minmax(0,1fr)] gap-x-3 gap-y-2 border-t px-3.5 py-3 text-ui leading-5">
          {fields.map((field) => (
            <React.Fragment key={field.key}>
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="min-w-0 wrap-break-word whitespace-pre-wrap text-foreground">
                {field.value}
              </dd>
            </React.Fragment>
          ))}
          {approval?.body && (
            <>
              <dt className="text-muted-foreground">Body</dt>
              <dd className="min-w-0">
                <ApprovalBody text={approval.body} />
              </dd>
            </>
          )}
          {approval?.reason && (
            <>
              <dt className="text-muted-foreground">Why</dt>
              <dd className="min-w-0 wrap-break-word text-muted-foreground">
                "{approval.reason}"
              </dd>
            </>
          )}
        </dl>
      )}
      {state === "pending" ? (
        <div className="border-t bg-subtle px-3.5 py-2.5">
          <div
            ref={anchorRef}
            data-slot="approval-actions"
            className="flex items-center justify-end gap-2 [&>button]:shrink-0"
          >
            <span className="mr-auto min-w-0 text-xs text-muted-foreground">
              The run waits until you answer.
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => id !== null && controls.answer(id, "deny")}
            >
              Deny
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => id !== null && controls.answer(id, "approve")}
            >
              Approve
            </Button>
          </div>
        </div>
      ) : (
        <div
          data-slot="approval-answer"
          className="flex flex-col gap-0.5 border-t bg-subtle px-3.5 py-2.5 text-xs leading-5 text-muted-foreground"
        >
          <p>
            <span className="font-medium text-foreground">
              {denied ? "You denied this call." : "You approved this call."}
            </span>{" "}
            The run goes on after your last answer.
          </p>
          {approval?.note && (
            <p className="wrap-break-word whitespace-pre-wrap">
              Your note: "{approval.note}"
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/** Why the last answer of this approval did not count. It stays at the step. */
export function AnswerError({ approvalId }: { approvalId: string }) {
  const { answerError } = useRunControls()
  if (answerError?.approvalId !== approvalId) return null
  return (
    <p role="alert" className="mt-2 text-xs leading-5 text-destructive">
      {answerError.message}
    </p>
  )
}
