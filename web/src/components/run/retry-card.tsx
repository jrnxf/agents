import { Link } from "@tanstack/react-router"
import { CircleXIcon, DatabaseIcon, RotateCcwIcon } from "lucide-react"

import { useRunControls } from "./controls"
import { EndCard, EndPart, PaneCode } from "./end-card"
import { stoppedTitle } from "./failure-view"
import { failureView, type RunFailure } from "@/api/failure"
import { CodeSpans } from "@/components/chat/code-spans"
import { CopyAction } from "@/components/chat/copy-action"
import { inputText } from "@/components/chat/steps"
import { Button, buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { StreamStep } from "@jrnxf/agents/chat/client"
import type { ApiFailedRequest } from "@platform/http/api-types"

import type { AnchorRef } from "@/components/chat/anchors"

/** What the end card of a failed run needs, beside the failure itself. */
export type FailureContext = {
  failure: RunFailure
  /** The step of the last text of the model, or null when it has none. */
  saidAt: number | null
  agentId: string
  runId: string
  pool: "plan" | "api"
  endedAt: string | null
  /** The failed model request of the typed cause, with its raw error. */
  request: ApiFailedRequest | null
}

/** The command to fix the cause, with a copy button. */
function FixCommand({ command }: { command: string }) {
  return (
    <div
      data-slot="fix-command"
      className="flex items-center gap-2 rounded-md border bg-muted/50 py-1.5 pr-1.5 pl-3 font-mono text-ui leading-5"
    >
      <span aria-hidden className="text-muted-foreground/60 select-none">
        $
      </span>
      <code className="min-w-0 flex-1 wrap-anywhere">{command}</code>
      <CopyAction text={command} label="Copy command" />
    </div>
  )
}

/**
 * Custom: the end card of a failed run with no typed cause, at its failed
 * step. It says why the run failed, what to do, and offers only the retry
 * that can pass.
 */
export function RetryCard({
  failure,
  call = null,
  saidAt,
  agentId,
  anchorRef,
}: {
  failure: RunFailure
  /** The failed call, for its input. */
  call?: StreamStep | null
  /** The step of the last text of the model, for the quote. */
  saidAt?: number | null
  /** The agent of the run, for the link to its Store tab. */
  agentId?: string
  anchorRef?: AnchorRef
}) {
  const controls = useRunControls()
  const busy = controls.retrying !== null
  const view = failureView(failure)
  const { step } = failure
  const fromStep = view.fromStep && step !== null
  // The store holds the input of the agent, so a fix that writes the store
  // gets a link to it. A store set command names its agent and its key: the
  // link opens that key ready to fill, and it is the main action of the card.
  const target = agentId === undefined ? null : view.storeTarget
  const store =
    target === null &&
    agentId !== undefined &&
    /\bstore\b/.test(view.command ?? "")
      ? agentId
      : null
  // The quote is left out when the quoted step is the step just above.
  const said = view.said !== null && saidAt !== step ? view.said : null
  const message = view.said === null ? failure.message : null
  const input = call === null ? null : inputText(call)
  return (
    <EndCard
      slot="retry-actions"
      data-failure-kind={failure.kind ?? "unknown"}
      tone="failed"
      icon={<CircleXIcon />}
      title={step === null ? view.heading : stoppedTitle(step)}
      subtitle={step === null ? view.label : view.heading}
      error={message}
      panes={[
        ...(input === null
          ? []
          : [{ label: "Input", body: <PaneCode text={input} /> }]),
        ...(failure.detail
          ? [{ label: "Details", body: <PaneCode text={failure.detail} /> }]
          : []),
      ]}
      note={view.note}
      anchorRef={anchorRef}
      alert={controls.retryError}
      buttons={
        <>
          {target !== null && (
            <Link
              to="/agents/$agentId"
              params={{ agentId: target.agentId }}
              search={{ tab: "store", key: target.key }}
              className={buttonVariants({ size: "sm" })}
            >
              {target.agentId === agentId
                ? `Add ${target.key} in Store`
                : `Add ${target.key} in the store of ${target.agentId}`}
            </Link>
          )}
          {store !== null && (
            <Link
              to="/agents/$agentId"
              params={{ agentId: store }}
              search={{ tab: "store" }}
              className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
            >
              <DatabaseIcon />
              Open Store
            </Link>
          )}
          <Button
            size="sm"
            // With no retry from the step this is the one way to retry, unless
            // the fix in the Store comes first.
            variant={fromStep || target !== null ? "outline" : "default"}
            disabled={busy}
            onClick={() => controls.retry("start")}
          >
            {!fromStep && <RotateCcwIcon />}
            Retry from the start
          </Button>
          {fromStep && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => controls.retry("step")}
            >
              <RotateCcwIcon />
              Retry from step {step}
            </Button>
          )}
        </>
      }
    >
      {said && (
        <EndPart>
          <h5 className="mb-1.5 font-medium text-foreground">
            What the agent said
          </h5>
          <blockquote className="border-l-2 py-0.5 pl-3 wrap-break-word whitespace-pre-wrap text-foreground">
            <CodeSpans text={said} />
            {saidAt != null && (
              <span className="block text-xs text-muted-foreground/70">
                Step {saidAt} · last text of the model
              </span>
            )}
          </blockquote>
        </EndPart>
      )}
      {view.command && (
        <EndPart>
          <h5 className="mb-1.5 font-medium text-foreground">What to do</h5>
          <FixCommand command={view.command} />
        </EndPart>
      )}
    </EndCard>
  )
}
