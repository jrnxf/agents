import * as React from "react"
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleSlashIcon,
  CircleXIcon,
  LoaderCircleIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import type { StreamStep } from "@/api/sse"
import { diffView, terminalView } from "@/api/steps"
import { failureView } from "@/api/failure"
import {
  formatStepCost,
  formatStepDuration,
  type ApprovalCardState,
} from "@/api/transcript"
import {
  callSummary,
  toolArgument,
  toolResultLine,
  type CallGroup,
  type Turn,
} from "@/api/turns"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { CodeSpans } from "./code-spans"
import { DiffBlock, DiffCounts } from "./diff-block"
import { useAnchorRef } from "./pinned-bar"
import {
  AnswerError,
  CopyAction,
  IoBlock,
  inputText,
  RetryCard,
  showsError,
  ToolStep,
  type FailureContext,
} from "./steps"
import { TerminalBlock } from "./terminal-block"

/* ------------------------------------------------------------------
   One call, for the sheet of a phone
------------------------------------------------------------------ */

/** One call of the run, in the order of the run. */
export type SheetCall = {
  step: StreamStep
  turn: number
  durationMs: number | null
}

/** The calls of the turns that show as lines, one by one. */
export function sheetCalls(turns: readonly Turn[]): SheetCall[] {
  const calls: SheetCall[] = []
  for (const turn of turns) {
    for (const group of turn.calls) {
      if (group.apart) continue
      for (const one of group.each.length > 0 ? group.each : [group]) {
        const [step] = one.steps
        if (step !== undefined) {
          calls.push({ step, turn: turn.index, durationMs: one.durationMs })
        }
      }
    }
  }
  return calls
}

const OpenCallContext = React.createContext<(step: number) => void>(() => {})

/* ------------------------------------------------------------------
   Pieces
------------------------------------------------------------------ */

function duration(ms: number | null): string {
  if (ms === null) return ""
  // A call of a few milliseconds must not read as no time at all.
  return ms < 50 ? "<0.1s" : formatStepDuration(ms)
}

function CallIcon({ group }: { group: CallGroup }) {
  if (group.running > 0) {
    return (
      <LoaderCircleIcon
        aria-label="Running"
        className="size-3.5 animate-spin text-live"
      />
    )
  }
  if (group.errors > 0) {
    return (
      <CircleXIcon aria-label="Failed" className="size-3.5 text-destructive" />
    )
  }
  if (group.ok === 0 && group.stopped > 0) {
    return (
      <CircleSlashIcon
        aria-label="Stopped"
        className="size-3.5 text-muted-foreground"
      />
    )
  }
  return <CheckIcon aria-label="Done" className="size-3.5 text-pass" />
}

/** What the call sent and got: its diff, its terminal or its input and output. */
function CallDetail({ step }: { step: StreamStep }) {
  if (step.format === "terminal" && !showsError(step)) {
    return (
      <TerminalBlock
        view={terminalView(step)}
        startedAt={step.startedAt}
        limitSec={step.limitSec}
      />
    )
  }
  const diff = step.format === "diff" ? diffView(step) : null
  if (diff !== null && step.output !== null) {
    return <DiffBlock view={diff} text={step.output} />
  }
  const input = inputText(step)
  return (
    <div className="flex flex-col gap-2">
      {input && <IoBlock label="Input" value={input} />}
      {step.output !== null && (
        <IoBlock
          label="Output"
          value={step.output}
          destructive={showsError(step)}
        />
      )}
    </div>
  )
}

/**
 * One line for the calls of one tool in a turn: "rss.fetch ×13 13 ok, in
 * parallel". It opens to each call, and a single call opens to what it sent
 * and got.
 */
function CallLine({ group }: { group: CallGroup }) {
  const summary = callSummary(group)
  const [only] = group.steps
  const diff =
    group.steps.length === 1 && only?.format === "diff" ? diffView(only) : null
  return (
    <Collapsible data-call-line={group.toolName}>
      <CollapsibleTrigger
        data-call={group.toolName}
        className="group/call grid w-full grid-cols-[0.875rem_minmax(0,1fr)_auto] items-center gap-x-2 rounded-sm py-0.5 text-left text-[0.8125rem] leading-5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <CallIcon group={group} />
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 font-mono text-foreground">
            {group.toolName}
          </span>
          {summary.times && (
            <span className="shrink-0 text-muted-foreground num">
              ×{group.steps.length}
            </span>
          )}
          {diff !== null ? (
            <DiffCounts view={diff} className="text-xs" />
          ) : (
            <span className="truncate text-muted-foreground">
              {summary.text}
            </span>
          )}
          <ChevronRightIcon
            aria-hidden
            className="size-3 shrink-0 text-muted-foreground/60 transition-transform group-data-panel-open/call:rotate-90"
          />
        </span>
        <span className="text-muted-foreground num">
          {duration(group.durationMs)}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-1 pb-2 pl-[1.375rem]">
        {group.each.length > 0 ? (
          <div className="flex flex-col">
            {group.each.map((one) => (
              <CallLine key={one.id} group={one} />
            ))}
          </div>
        ) : (
          only && <CallDetail step={only} />
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

/** A phone shows the calls as chips. A chip opens the call in a sheet. */
function CallChip({ group }: { group: CallGroup }) {
  const open = React.useContext(OpenCallContext)
  const [first] = group.steps
  const many = group.steps.length > 1
  const arg = many ? "" : toolArgument(first?.input ?? null)
  return (
    <button
      type="button"
      data-chip={group.toolName}
      onClick={() => first && open(first.step)}
      className={cn(
        "inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-md border bg-muted/50 px-[7px] font-mono text-xs text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        group.errors > 0 && "border-destructive/40 text-destructive"
      )}
    >
      <span className="shrink-0">{group.toolName}</span>
      {many && (
        <span className="text-muted-foreground num">×{group.steps.length}</span>
      )}
      {arg && <span className="truncate text-muted-foreground">{arg}</span>}
    </button>
  )
}

/** The thinking that the model shared: a short quote that opens to all of it. */
function ThinkingQuote({ text }: { text: string }) {
  const [open, setOpen] = React.useState(false)
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen((v) => !v)}
      className={cn(
        "mt-1.5 ml-[1.625rem] block border-l-2 border-border pl-2.5 text-left text-[0.8125rem] leading-5 text-muted-foreground italic outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:ml-8 md:not-italic",
        open ? "whitespace-pre-wrap" : "line-clamp-2"
      )}
    >
      {text}
    </button>
  )
}

/** Receives the buttons of one card, by a key of its own, for the pinned bar. */
type RegisterAnchor = (key: string, el: HTMLElement | null) => void

/**
 * A call that stays a step of its own. Its buttons report under the key of
 * the step, as one turn can hold two approval cards.
 */
function ApartStep({
  step,
  card,
  failureMessage,
  anchorKey,
  registerAnchor,
}: {
  step: Turn["steps"][number]
  card: boolean
  failureMessage: string | null
  anchorKey: string
  registerAnchor?: RegisterAnchor
}) {
  const anchorRef = useAnchorRef(registerAnchor, anchorKey)
  return (
    <div data-slot="step" data-step={step.step}>
      <ToolStep
        step={step}
        card={card}
        failureMessage={failureMessage}
        anchorRef={anchorRef}
      />
      {step.approval?.id != null && (
        <AnswerError approvalId={step.approval.id} />
      )}
    </div>
  )
}

/** The calls of a turn: a line for each tool, or chips on a phone. */
function TurnCalls({
  turn,
  cards,
  failedStep,
  failure,
  registerAnchor,
}: {
  turn: Turn
  cards: ReadonlyMap<number, ApprovalCardState>
  failedStep: number | null
  failure: FailureContext | null
  registerAnchor?: RegisterAnchor
}) {
  // A call that stays apart breaks the run of chips.
  const parts: Array<CallGroup | CallGroup[]> = []
  for (const group of turn.calls) {
    const last = parts.at(-1)
    if (group.apart) parts.push(group)
    else if (Array.isArray(last)) last.push(group)
    else parts.push([group])
  }
  if (parts.length === 0) return null
  return (
    <div className="mt-1 ml-[1.625rem] flex flex-col gap-1 md:ml-8">
      {parts.map((part) => {
        if (Array.isArray(part)) {
          const key = part[0]?.id ?? "calls"
          return (
            <React.Fragment key={key}>
              <div className="hidden flex-col md:flex">
                {part.map((group) => (
                  <CallLine key={group.id} group={group} />
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5 py-0.5 md:hidden">
                {part.map((group) => (
                  <CallChip key={group.id} group={group} />
                ))}
              </div>
            </React.Fragment>
          )
        }
        const [step] = part.steps
        if (step === undefined) return null
        const failed = step.step === failedStep ? failure : null
        return (
          <ApartStep
            key={part.id}
            step={step}
            card={cards.has(step.step)}
            failureMessage={
              failed === null ? null : failureView(failed.failure).stepError
            }
            anchorKey={`${turn.id}#${step.step}`}
            registerAnchor={registerAnchor}
          />
        )
      })}
    </div>
  )
}

/* ------------------------------------------------------------------
   The turn
------------------------------------------------------------------ */

/**
 * One model turn: its number, its title, its time and cost, then what the
 * model wrote and the calls it made.
 */
export const TurnRow = React.memo(function TurnRow({
  turn,
  cards,
  failedStep,
  failure,
  registerAnchor,
}: {
  turn: Turn
  /** The calls of a waiting run that show an approval card, by step. */
  cards: ReadonlyMap<number, ApprovalCardState>
  /** The step of the turn where the run failed. */
  failedStep: number | null
  failure: FailureContext | null
  /** Receives the buttons of each card and of the retry, for the pinned bar. */
  registerAnchor?: RegisterAnchor
}) {
  const retryRef = useAnchorRef(registerAnchor, `${turn.id}#retry`)
  const streaming = turn.steps.some(
    (s) => s.kind === "text" && s.status === "running"
  )
  const failedAt =
    failedStep === null
      ? undefined
      : turn.steps.find((s) => s.step === failedStep)
  const cost = formatStepCost(turn.costUsd)
  return (
    <section
      data-turn={turn.index}
      data-first-step={turn.steps[0]?.step}
      data-last-step={turn.steps.at(-1)?.step}
      aria-label={`Turn ${turn.index}`}
      className="border-t py-2.5"
    >
      <div className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-baseline gap-x-2.5 md:grid-cols-[1.375rem_minmax(0,1fr)_auto]">
        <span className="text-xs text-muted-foreground/70 num">
          {turn.index}
        </span>
        <h4 className="text-sm leading-5 font-medium wrap-break-word text-foreground">
          {turn.live && turn.calls.length === 0 && turn.text === "" ? (
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
              {turn.title}
            </span>
          ) : (
            <CodeSpans text={turn.title} />
          )}
        </h4>
        <span className="flex gap-2 text-[0.8125rem] whitespace-nowrap text-muted-foreground num">
          <span>{duration(turn.durationMs)}</span>
          {cost && <span>{cost}</span>}
        </span>
      </div>
      {(turn.body !== "" || streaming) && (
        <p
          data-slot="turn-text"
          className="mt-1 ml-[1.625rem] text-sm leading-6 wrap-break-word whitespace-pre-wrap text-foreground/90 md:ml-8"
        >
          <CodeSpans text={turn.body} />
          {streaming && <span className="caret" />}
        </p>
      )}
      {turn.thinking !== "" && <ThinkingQuote text={turn.thinking} />}
      <TurnCalls
        turn={turn}
        cards={cards}
        failedStep={failedStep}
        failure={failure}
        registerAnchor={registerAnchor}
      />
      {failure && failedAt && (
        <div className="mt-2.5 ml-[1.625rem] md:ml-8">
          <RetryCard
            failure={{ ...failure.failure, step: failedAt.step }}
            // A failed tool call shows its own error above the card.
            showMessage={!showsError(failedAt)}
            saidAt={failure.saidAt}
            agentId={failure.agentId}
            anchorRef={retryRef}
          />
        </div>
      )}
    </section>
  )
})

/* ------------------------------------------------------------------
   The sheet of a phone
------------------------------------------------------------------ */

type Pane = "output" | "input"

/** What one call got, or what it sent, as text to read and copy. */
function paneText(step: StreamStep, pane: Pane): string {
  if (pane === "input") return inputText(step) ?? ""
  return step.output ?? step.liveOutput ?? ""
}

/**
 * The calls of the run in a bottom sheet, for a phone. It opens at the chip
 * that the owner tapped, and steps through every call of the run.
 */
export function CallSheetProvider({
  turns,
  children,
}: {
  turns: readonly Turn[]
  children: React.ReactNode
}) {
  const calls = React.useMemo(() => sheetCalls(turns), [turns])
  const [at, setAt] = React.useState<number | null>(null)
  const [pane, setPane] = React.useState<Pane>("output")
  const index = at === null ? -1 : calls.findIndex((c) => c.step.step === at)
  const call = calls[index]
  const prev = calls[index - 1]
  const next = calls[index + 1]
  const open = React.useCallback((step: number) => {
    setPane("output")
    setAt(step)
  }, [])
  const text = call ? paneText(call.step, pane) : ""
  return (
    <OpenCallContext.Provider value={open}>
      {children}
      <Sheet
        open={call !== undefined}
        onOpenChange={(o) => {
          if (!o) setAt(null)
        }}
      >
        <SheetContent
          side="bottom"
          className="max-h-[85dvh] gap-3 rounded-t-xl pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          {call && (
            <>
              <SheetHeader className="gap-0.5 px-4 pt-4 pb-0">
                <SheetTitle className="pr-8 font-mono text-sm">
                  {call.step.toolName}
                  <span className="block truncate font-normal text-muted-foreground">
                    {toolArgument(call.step.input)}
                  </span>
                </SheetTitle>
                <SheetDescription className="text-xs num">
                  Turn {call.turn}
                  {call.durationMs !== null &&
                    ` · ${formatStepDuration(call.durationMs)}`}
                </SheetDescription>
              </SheetHeader>
              <div className="px-4">
                <SegmentedControl size="sm" aria-label="Show">
                  {(["output", "input"] as const).map((p) => (
                    <SegmentedControlItem
                      key={p}
                      aria-pressed={pane === p}
                      data-pressed={pane === p ? "" : undefined}
                      onClick={() => setPane(p)}
                    >
                      {p === "output" ? "Output" : "Input"}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
              <pre
                data-pane={pane}
                className={cn(
                  "mx-4 min-h-24 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-5 wrap-break-word whitespace-pre-wrap",
                  pane === "output" &&
                    showsError(call.step) &&
                    "text-destructive"
                )}
              >
                {text || (
                  <span className="text-muted-foreground">
                    {pane === "output"
                      ? toolResultLine(call.step.output) || "No output yet."
                      : "No input."}
                  </span>
                )}
              </pre>
              <SheetFooter className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-2 pt-0">
                <Button
                  variant="ghost"
                  size="sm"
                  className="justify-start font-mono text-xs"
                  disabled={prev === undefined}
                  onClick={() => prev && open(prev.step.step)}
                >
                  <ChevronLeftIcon />
                  <span className="truncate">{prev?.step.toolName}</span>
                </Button>
                <CopyAction
                  text={text}
                  label={pane === "output" ? "Copy output" : "Copy input"}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="justify-end font-mono text-xs"
                  disabled={next === undefined}
                  onClick={() => next && open(next.step.step)}
                >
                  <span className="truncate">{next?.step.toolName}</span>
                  <ChevronRightIcon />
                </Button>
              </SheetFooter>
            </>
          )}
        </SheetContent>
      </Sheet>
    </OpenCallContext.Provider>
  )
}
