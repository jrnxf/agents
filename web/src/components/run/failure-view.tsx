import {
  ChevronRightIcon,
  CircleXIcon,
  ClockIcon,
  PlayIcon,
  RotateCcwIcon,
  WrenchIcon,
} from "lucide-react"

import { useRunControls } from "./controls"
import { causeView, type CauseView, type LimitMeter } from "@/api/failure-cause"
import { useBudgetOverride } from "@/api/queries"
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtHeader,
  ChainOfThoughtStep,
  ChainOfThoughtSteps,
} from "@/components/ai/chain-of-thought"
import { Message } from "@/components/ai/message"
import { panelMotion } from "@/components/ai/panel-motion"
import { CodeSpans } from "@/components/chat/code-spans"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type { FailureContext } from "./retry-card"
import type { AnchorRef } from "@/components/chat/anchors"

/** Red for a failed run, amber for a queued run that a limit holds. */
type Tone = "failed" | "held"

/** A raw text of the failure, with where it came from. */
export type RawText = { source: string; text: string }

/** The raw texts of a failed run: the reply of the API, then the run row. */
export function rawTexts(failure: FailureContext): RawText[] {
  const { request } = failure
  const { message, detail, kind, cause } = failure.failure
  const out: RawText[] = []
  if (request?.error) {
    out.push({
      source:
        cause?.layer === "model_proxy"
          ? "Model proxy reply"
          : "Model API reply",
      text: request.error,
    })
  }
  if (message) {
    out.push({
      source:
        kind === "result" ? "Last message of the agent" : "Failure message",
      text: message,
    })
  }
  if (detail) out.push({ source: "Detail", text: detail })
  // The same text from two places shows once.
  return out.filter(
    (raw, i) => out.findIndex((other) => other.text === raw.text) === i,
  )
}

/** The view of the cause of a failed run, at its failed step. */
export function causeOf(
  failure: FailureContext,
  step: number | null,
  now: number,
): CauseView | null {
  const { cause, copy } = failure.failure
  if (cause === undefined) return null
  return causeView({
    cause,
    step,
    stepCopyOk: copy === undefined || copy === "ok",
    pool: failure.pool,
    agentId: failure.agentId,
    request: failure.request,
    endedAt: failure.endedAt,
    queued: false,
    now,
  })
}

function useFailedCauseView(
  failure: FailureContext,
  step: number | null,
): CauseView | null {
  return causeOf(failure, step, useNow())
}

/** The facts of the failed call, as a list of label and value. */
export function CauseFacts({ facts }: { facts: CauseView["facts"] }) {
  return (
    <dl
      data-slot="cause-facts"
      className="grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-lg border bg-card px-3 py-2.5 text-[0.8125rem] leading-5 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-1"
    >
      {/* On a phone each label sits over its value, as in the mock. */}
      {facts.map(([label, value]) => (
        <div key={label} className="min-w-0 sm:contents">
          <dt className="text-xs text-muted-foreground sm:text-[0.8125rem]">
            {label}
          </dt>
          <dd className="min-w-0 wrap-anywhere text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * The raw texts, behind a disclosure, as the service kept them. It starts
 * open for the input class: there the raw error is the first step of the fix.
 */
function RawDisclosure({ raw, open }: { raw: RawText[]; open: boolean }) {
  if (raw.length === 0) return null
  return (
    <Collapsible data-slot="cause-raw" defaultOpen={open}>
      <CollapsibleTrigger className="group/raw -ml-1 flex items-center gap-1 rounded-sm px-1 text-xs leading-5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 transition-transform duration-200 group-data-[panel-open]/raw:rotate-90"
        />
        Raw error
      </CollapsibleTrigger>
      <CollapsibleContent className={panelMotion}>
        <div className="flex flex-col gap-2 pt-1.5">
          {raw.map((entry) => (
            <figure
              key={entry.source}
              className="rounded-md bg-muted px-3 py-2.5 font-mono text-xs leading-5"
            >
              <pre className="wrap-anywhere whitespace-pre-wrap text-destructive">
                {entry.text}
              </pre>
              <figcaption className="mt-1 font-sans text-muted-foreground">
                {entry.source}
              </figcaption>
            </figure>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** One limit record as a bar: the use, the limit and its reset. */
function Meter({ meter, tone }: { meter: LimitMeter; tone: Tone }) {
  return (
    <div data-slot="limit-meter" data-held={meter.held || undefined}>
      <div className="flex items-baseline justify-between gap-3 text-[0.8125rem] leading-5">
        <span className="min-w-0 text-muted-foreground">
          {meter.label}
          <span className="text-muted-foreground/70"> · {meter.scope}</span>
        </span>
        <span className="shrink-0 font-medium text-foreground num">
          {meter.text}
        </span>
      </div>
      <div
        role="img"
        aria-label={`${meter.label}, ${meter.scope}: ${meter.text}`}
        className="relative mt-1 h-1.5 rounded-[3px] bg-track"
      >
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-[3px]",
            !meter.held
              ? "bg-muted-foreground/50"
              : tone === "held"
                ? "bg-attn-dot"
                : "bg-destructive",
          )}
          style={{ width: `${meter.value * 100}%` }}
        />
        {meter.mark !== null && (
          <span
            aria-hidden
            className="absolute -inset-y-1 w-0.5 rounded-full bg-foreground"
            style={{ left: `${meter.mark * 100}%` }}
          />
        )}
      </div>
      <p className="mt-1 text-xs leading-[1.125rem] text-muted-foreground num">
        {meter.sub}
      </p>
      {meter.override && (
        <p className="text-xs leading-[1.125rem] text-muted-foreground">
          {meter.override}
        </p>
      )}
    </div>
  )
}

export function LimitMeters({
  meters,
  tone,
}: {
  meters: LimitMeter[]
  tone: Tone
}) {
  if (meters.length === 0) return null
  return (
    <div data-slot="limit-meters" className="flex flex-col gap-3">
      {meters.map((meter) => (
        <Meter key={meter.limit} meter={meter} tone={tone} />
      ))}
    </div>
  )
}

/** The line of the failed call: its name, target, status and state. */
function CallLine({ view, tone }: { view: CauseView; tone: Tone }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
      <span className="shrink-0 font-medium text-foreground/85">
        {view.callName}
      </span>
      {view.callTarget && (
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
          {view.callTarget}
        </span>
      )}
      {view.statusLabel && tone === "failed" && (
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          {view.statusLabel}
        </span>
      )}
      <span
        className={cn(
          "shrink-0 rounded-full px-1.5 text-[0.6875rem] leading-[1.125rem] font-medium",
          tone === "held"
            ? "bg-attn-soft text-attn"
            : "bg-destructive/10 text-destructive",
        )}
      >
        {tone === "held" ? "Waiting" : "Failed"}
      </span>
    </span>
  )
}

/**
 * Custom: the failed call as a row of the timeline, as a failed tool call
 * is. It opens to its facts, the limit records and the raw error.
 */
export function FailedCallStep({
  view,
  raw,
  tone = "failed",
}: {
  view: CauseView
  raw: RawText[]
  tone?: Tone
}) {
  return (
    <ChainOfThoughtStep
      data-slot="failed-call"
      status="active"
      icon={
        tone === "held" ? (
          <ClockIcon className="text-attn" />
        ) : (
          <CircleXIcon className="text-destructive" />
        )
      }
    >
      <div className="flex min-h-6 items-center text-sm">
        <CallLine view={view} tone={tone} />
      </div>
      <div className="mt-2 flex flex-col gap-3">
        <LimitMeters meters={view.meters} tone={tone} />
        <CauseFacts facts={view.facts} />
        <RawDisclosure raw={raw} open={view.class === "input"} />
      </div>
    </ChainOfThoughtStep>
  )
}

/**
 * The facts and the raw error of a failed tool call. The row of the call
 * is the failed call, so these go under it.
 */
export function ToolCauseFacts({
  view,
  raw,
}: {
  view: CauseView
  raw: RawText[]
}) {
  return (
    <div data-slot="failed-call" className="mt-2 flex flex-col gap-3">
      <LimitMeters meters={view.meters} tone="failed" />
      <CauseFacts facts={view.facts} />
      <RawDisclosure raw={raw} open={view.class === "input"} />
    </div>
  )
}

/**
 * Custom: the fix card under the failed call. The class picks the title,
 * the next action and the order of the buttons.
 */
export function FixCard({
  view,
  tone,
  runId,
  anchorRef,
}: {
  view: CauseView
  tone: Tone
  runId: string
  anchorRef?: AnchorRef
}) {
  const controls = useRunControls()
  const override = useBudgetOverride(runId)
  const busy = controls.retrying !== null
  const { retry } = view
  const retryButton = retry && (
    <Button
      size="sm"
      variant={retry.first ? "default" : "outline"}
      disabled={busy}
      onClick={() => controls.retry(retry.from)}
    >
      <RotateCcwIcon />
      {retry.label}
    </Button>
  )
  const overrideError = override.error === null ? null : override.error.message
  const error = tone === "failed" ? controls.retryError : overrideError
  const hasButtons = retry !== null || view.override
  return (
    <section
      data-slot="fix-card"
      data-class={view.class}
      className="rounded-lg border bg-card text-sm leading-5"
    >
      <div className="px-4 pt-3.5 pb-3">
        <h4 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.9375rem] leading-[1.375rem] font-medium text-foreground">
          <span
            className={cn(
              "inline-flex h-5 items-center rounded-md border px-1.5 text-xs font-medium",
              tone === "held"
                ? "border-attn/40 text-attn"
                : "border-destructive/40 text-destructive",
            )}
          >
            {view.layerLabel}
          </span>
          {view.title}
        </h4>
        <p className="mt-1 text-[0.8125rem] leading-5 text-muted-foreground">
          {view.say}
        </p>
        <h5 className="mt-3 mb-1 text-xs leading-4 font-normal text-muted-foreground">
          What to do
        </h5>
        <ol className="list-decimal space-y-1 pl-5 text-foreground marker:text-muted-foreground">
          {view.fix.map((step) => (
            <li key={step} className="pl-0.5">
              <CodeSpans text={step} />
            </li>
          ))}
        </ol>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t px-4 py-3">
        <p className="min-w-48 flex-1 text-[0.8125rem] text-muted-foreground">
          {view.note}
        </p>
        {hasButtons && (
          <div ref={anchorRef} className="flex flex-wrap items-center gap-2">
            {retry?.first && retryButton}
            {view.override && (
              <Button
                size="sm"
                disabled={override.isPending}
                onClick={() => override.mutate()}
              >
                <PlayIcon />
                Start past the limit
              </Button>
            )}
            {!retry?.first && retryButton}
          </div>
        )}
      </div>
      {error !== null && (
        <p
          role="alert"
          className="px-4 pb-3 text-xs leading-5 text-destructive"
        >
          {error}
        </p>
      )}
    </section>
  )
}

/** The fix card as the last step of the timeline. */
export function FixStep(props: React.ComponentProps<typeof FixCard>) {
  return (
    <ChainOfThoughtStep icon={<WrenchIcon />}>
      <FixCard {...props} />
    </ChainOfThoughtStep>
  )
}

/**
 * True when the failed step is a tool call and the cause is in the tool or
 * in GitHub: the row of the call is then the failed call.
 */
export function toolIsFailedCall(
  failure: FailureContext,
  stepKind: string,
): boolean {
  const layer = failure.failure.cause?.layer
  return stepKind === "tool" && (layer === "tool" || layer === "github")
}

/** The facts of a typed cause under the row of the failed tool call. */
export function ToolCause({
  failure,
  step,
}: {
  failure: FailureContext
  step: number
}) {
  const view = useFailedCauseView(failure, step)
  if (view === null) return null
  return <ToolCauseFacts view={view} raw={rawTexts(failure)} />
}

/**
 * The end of the timeline of a failed run with a typed cause: the failed
 * call, unless the row of a tool call is the failed call, then the fix card.
 */
export function CauseSteps({
  failure,
  step,
  callRow,
  anchorRef,
}: {
  failure: FailureContext
  step: number | null
  /** False when the row of the failed tool call stands for the call. */
  callRow: boolean
  anchorRef?: AnchorRef
}) {
  const view = useFailedCauseView(failure, step)
  if (view === null) return null
  return (
    <>
      {callRow && <FailedCallStep view={view} raw={rawTexts(failure)} />}
      <FixStep
        view={view}
        tone="failed"
        runId={failure.runId}
        anchorRef={anchorRef}
      />
    </>
  )
}

/**
 * A run with a typed cause whose failure no turn holds: the failed call in a
 * timeline of its own, then the fix card. A run that failed before its first
 * step has no failed step. A failed step that no turn shows, such as a step
 * of a subagent, keeps its number, so the retry can go on from it.
 */
export function StartFailure({
  failure,
  anchorRef,
}: {
  failure: FailureContext
  anchorRef?: AnchorRef
}) {
  const { step } = failure.failure
  return (
    <Message from="assistant" data-slot="agent-message">
      <ChainOfThought defaultOpen>
        <ChainOfThoughtHeader>
          {step === null ? "Did not start" : `Failed at step ${step}`}
        </ChainOfThoughtHeader>
        <ChainOfThoughtContent>
          <ChainOfThoughtSteps>
            <CauseSteps
              failure={failure}
              step={step}
              callRow
              anchorRef={anchorRef}
            />
          </ChainOfThoughtSteps>
        </ChainOfThoughtContent>
      </ChainOfThought>
    </Message>
  )
}
