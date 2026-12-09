import { Link } from "@tanstack/react-router"
import {
  ChevronRightIcon,
  CircleXIcon,
  DatabaseIcon,
  RotateCcwIcon,
} from "lucide-react"

import { useRunControls } from "./controls"
import { failureView, type RunFailure } from "@/api/failure"
import { CodeSpans } from "@/components/chat/code-spans"
import { CopyAction } from "@/components/chat/copy-action"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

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
      className="flex items-center gap-2 rounded-md border bg-muted/50 py-1.5 pr-1.5 pl-3 font-mono text-[0.8125rem] leading-5"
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
 * Custom: the end card of a failed run, at its failed step. It says why the
 * run failed, what to do, and offers only the retry that can pass.
 */
export function RetryCard({
  failure,
  showMessage = true,
  saidAt,
  agentId,
  anchorRef,
}: {
  failure: RunFailure
  /** False when the failed step above already shows the message. */
  showMessage?: boolean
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
  const message =
    view.said === null && showMessage && failure.message
      ? failure.message
      : null
  return (
    <div
      data-slot="retry-actions"
      data-failure-kind={failure.kind ?? "unknown"}
      className="rounded-lg border bg-card p-4 text-sm leading-5"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <span className="inline-flex h-6 items-center gap-1 rounded-full bg-destructive/10 px-2 text-xs font-medium text-destructive">
          <CircleXIcon className="size-3.5" />
          {view.label}
        </span>
        <h4 className="min-w-48 flex-1 text-[0.9375rem] leading-[1.375rem] font-medium text-foreground">
          {view.heading}
        </h4>
      </div>

      {message && (
        <p className="mt-3 wrap-break-word whitespace-pre-wrap text-foreground">
          <CodeSpans text={message} />
        </p>
      )}

      {said && (
        <section className="mt-3.5">
          <h5 className="mb-1.5 text-xs leading-4 font-normal text-muted-foreground">
            What the agent said
          </h5>
          <blockquote className="border-l-2 py-0.5 pl-3 text-sm leading-[1.375rem] wrap-break-word whitespace-pre-wrap text-foreground">
            <CodeSpans text={said} />
            {saidAt != null && (
              <span className="block text-xs leading-[1.125rem] text-muted-foreground/70">
                Step {saidAt} · last text of the model
              </span>
            )}
          </blockquote>
        </section>
      )}

      {view.command && (
        <section className="mt-3.5">
          <h5 className="mb-1.5 text-xs leading-4 font-normal text-muted-foreground">
            What to do
          </h5>
          <FixCommand command={view.command} />
        </section>
      )}

      {failure.detail && (
        <Collapsible className="mt-3">
          <CollapsibleTrigger className="group/tech flex items-start gap-1.5 rounded-sm text-left text-xs leading-[1.125rem] text-muted-foreground/70 outline-none hover:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
            <ChevronRightIcon className="mt-0.5 size-3.5 shrink-0 transition-transform group-data-[panel-open]/tech:rotate-90" />
            Technical detail
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-1.5 ml-5 font-mono text-xs leading-[1.125rem] wrap-anywhere whitespace-pre-wrap text-muted-foreground">
            {failure.detail}
          </CollapsibleContent>
        </Collapsible>
      )}

      <div className="-mx-4 mt-4 -mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t px-4 py-3">
        <p className="min-w-56 flex-1 text-[0.8125rem] text-muted-foreground">
          {view.note}
        </p>
        <div ref={anchorRef} className="flex flex-wrap items-center gap-2">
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
            <RotateCcwIcon />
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
        </div>
      </div>
      {controls.retryError !== null && (
        <p
          role="alert"
          className="-mx-4 -mb-4 px-4 pb-3 text-xs leading-5 text-destructive"
        >
          {controls.retryError}
        </p>
      )}
    </div>
  )
}
