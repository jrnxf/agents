import { CircleXIcon, ClockIcon, PlayIcon, RotateCcwIcon } from "lucide-react"

import { useRunControls } from "./controls"
import { EndCard, EndPart, PaneCode, type EndTone } from "./end-card"
import { causeView, type CauseView, type LimitMeter } from "@/api/failure-cause"
import { useBudgetOverride } from "@/api/queries"
import { Message } from "@/components/ai/message"
import { inputText } from "@/components/chat/steps"
import { Button } from "@/components/ui/button"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type { StreamStep } from "@jrnxf/agents/chat/client"

import type { FailureContext } from "./retry-card"
import type { AnchorRef } from "@/components/chat/anchors"

type Tone = EndTone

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
      className="grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-lg border bg-card px-3 py-2.5 text-ui leading-5 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-1"
    >
      {/* On a phone each label sits over its value, as in the mock. */}
      {facts.map(([label, value]) => (
        <div key={label} className="min-w-0 sm:contents">
          <dt className="text-xs text-muted-foreground sm:text-ui">{label}</dt>
          <dd className="min-w-0 wrap-anywhere text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** One limit record as a bar: the use, the limit and its reset. */
function Meter({ meter, tone }: { meter: LimitMeter; tone: Tone }) {
  return (
    <div data-slot="limit-meter" data-held={meter.held || undefined}>
      <div className="flex items-baseline justify-between gap-3 text-ui leading-5">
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
      <p className="mt-1 text-xs leading-4.5 text-muted-foreground num">
        {meter.sub}
      </p>
      {meter.override && (
        <p className="text-xs leading-4.5 text-muted-foreground">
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

/** "The run stopped at step 4", or "The run did not start". */
export function stoppedTitle(step: number | null): string {
  return step === null
    ? "The run did not start"
    : `The run stopped at step ${step}`
}

/** The facts, the limit records and the other raw texts of a cause. */
function CauseDetails({
  view,
  raw,
  tone,
}: {
  view: CauseView
  raw: RawText[]
  tone: EndTone
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground">{view.say}</p>
      <LimitMeters meters={view.meters} tone={tone} />
      <CauseFacts facts={view.facts} />
      {raw.map((entry) => (
        <figure key={entry.source} className="flex flex-col gap-1">
          <figcaption className="text-xs text-muted-foreground">
            {entry.source}
          </figcaption>
          <PaneCode text={entry.text} />
        </figure>
      ))}
    </div>
  )
}

/** The retry buttons of a cause: from the start, then from the step. */
function RetryButtons({
  view,
  step,
}: {
  view: CauseView
  step: number | null
}) {
  const controls = useRunControls()
  const busy = controls.retrying !== null
  const { retry } = view
  if (retry === null) return null
  if (retry.from === "start" || step === null) {
    return (
      <Button size="sm" disabled={busy} onClick={() => controls.retry("start")}>
        <RotateCcwIcon />
        {retry.label}
      </Button>
    )
  }
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => controls.retry("start")}
      >
        Retry from the start
      </Button>
      <Button size="sm" disabled={busy} onClick={() => controls.retry("step")}>
        <RotateCcwIcon />
        Retry from step {step}
      </Button>
    </>
  )
}

/**
 * Custom: the one card of a failed run with a typed cause. It says where
 * the run stopped, the error once and what to do. The input and the facts
 * stay closed. The footer offers the retry that can pass.
 */
export function CauseCard({
  failure,
  step,
  call,
  anchorRef,
}: {
  failure: FailureContext
  step: number | null
  /** The failed call, for its name and its input. Null when none ran. */
  call: StreamStep | null
  anchorRef?: AnchorRef
}) {
  const controls = useRunControls()
  const view = useFailedCauseView(failure, step)
  if (view === null) return null
  const [first, ...rest] = rawTexts(failure)
  const atTool = call !== null && toolIsFailedCall(failure, call.kind)
  const input = call === null ? null : inputText(call)
  return (
    <EndCard
      slot="fix-card"
      data-class={view.class}
      tone="failed"
      icon={<CircleXIcon />}
      title={stoppedTitle(step)}
      subtitle={
        atTool ? (
          <>
            <code className="font-mono text-xs text-foreground">
              {call.toolName ?? view.callName}
            </code>{" "}
            failed, so the agent could not go on.
          </>
        ) : (
          view.title
        )
      }
      error={first?.text ?? null}
      fix={view.fix}
      panes={[
        ...(input === null
          ? []
          : [{ label: "Input", body: <PaneCode text={input} /> }]),
        {
          label: "Details",
          body: <CauseDetails view={view} raw={rest} tone="failed" />,
        },
      ]}
      note={view.note}
      buttons={<RetryButtons view={view} step={step} />}
      anchorRef={anchorRef}
      alert={controls.retryError}
    />
  )
}

/**
 * Custom: a queued run that a limit holds, in amber: nothing failed. It
 * says when the run starts, and offers "Start past the limit" for a budget
 * limit.
 */
export function HoldCard({ view, runId }: { view: CauseView; runId: string }) {
  const override = useBudgetOverride(runId)
  return (
    <EndCard
      slot="hold-card"
      data-class={view.class}
      tone="held"
      icon={<ClockIcon />}
      title={view.title}
      subtitle={view.say}
      fix={view.fix}
      panes={[
        {
          label: "Details",
          body: <CauseDetails view={view} raw={[]} tone="held" />,
        },
      ]}
      note={view.note}
      buttons={
        view.override && (
          <Button
            size="sm"
            disabled={override.isPending}
            onClick={() => override.mutate()}
          >
            <PlayIcon />
            Start past the limit
          </Button>
        )
      }
      alert={override.error === null ? null : override.error.message}
    >
      {view.meters.length > 0 && (
        <EndPart>
          <LimitMeters meters={view.meters} tone="held" />
        </EndPart>
      )}
    </EndCard>
  )
}

/**
 * A run with a typed cause whose failure no turn holds: a run that failed
 * before its first step, or at a step that no turn shows, such as a step
 * of a subagent. That step keeps its number, so the retry can go on from it.
 */
export function StartFailure({
  failure,
  anchorRef,
}: {
  failure: FailureContext
  anchorRef?: AnchorRef
}) {
  return (
    <Message from="assistant" data-slot="agent-message">
      <CauseCard
        failure={failure}
        step={failure.failure.step}
        call={null}
        anchorRef={anchorRef}
      />
    </Message>
  )
}
