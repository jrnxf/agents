import * as React from "react"
import {
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleXIcon,
  CopyIcon,
  CornerDownLeftIcon,
  DatabaseIcon,
  GitPullRequestArrowIcon,
  GlobeIcon,
  LoaderCircleIcon,
  MailIcon,
  PenLineIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldQuestionIcon,
  UnfoldVerticalIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import type { ApiJson } from "@platform/http/api-types"
import type { StreamStep } from "@/api/sse"
import {
  formatCount,
  formatStepCost,
  formatStepDuration,
  stepTokenLabel,
  toolArgument,
  toolResultLine,
  type GroupLine,
  type StepGroup,
} from "@/api/transcript"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Marker, MarkerContent } from "@/components/ui/marker"
import { Message, MessageContent, MessageFooter } from "@/components/ui/message"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"

/** Receives the element whose visibility decides the pinned bar. */
export type AnchorRef = (el: HTMLElement | null) => void

function toolIcon(tool: string) {
  if (tool.includes("search")) return <SearchIcon />
  if (tool.startsWith("fetch") || tool.startsWith("rss")) return <GlobeIcon />
  if (tool.startsWith("memory") || tool.startsWith("kv"))
    return <DatabaseIcon />
  if (tool.startsWith("github")) return <GitPullRequestArrowIcon />
  if (tool.startsWith("ci")) return <WorkflowIcon />
  if (tool.startsWith("mail")) return <MailIcon />
  return <WrenchIcon />
}

/* ------------------------------------------------------------------
   The clock of a step that runs now. The stream sends no time while a
   step is open, so the browser counts from the start of the step.
------------------------------------------------------------------ */

function useElapsedMs(startedAt: number | null): number | null {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (startedAt === null) return
    const timer = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(timer)
  }, [startedAt])
  return startedAt === null ? null : Math.max(0, now - startedAt)
}

function LiveDuration({ startedAt }: { startedAt: number | null }) {
  const elapsed = useElapsedMs(startedAt)
  return elapsed === null ? null : formatStepDuration(elapsed)
}

/* ------------------------------------------------------------------
   Step shell: number gutter, content, and a meta column that shows
   duration and cost without a click. Custom: AI Elements has no part
   for per-step time and cost.
------------------------------------------------------------------ */

type Meta = {
  /** The step runs now: the clock counts and the cost is not known. */
  live?: { startedAt: number | null; word: string }
  /** The step waits for the owner. */
  waiting?: boolean
  duration: string
  cost: string
  tokens: string
  /** Set when the token line opens the token counts. */
  onToggle?: () => void
  open?: boolean
}

function StepMeta({ meta }: { meta: Meta }) {
  const { live } = meta
  return (
    <div
      data-slot="step-meta"
      className="flex flex-col items-end gap-0.5 text-xs leading-5 text-muted-foreground num"
    >
      {meta.waiting ? (
        <div className="whitespace-nowrap text-attn">waiting</div>
      ) : (
        <div className="flex items-baseline justify-end whitespace-nowrap">
          <span className={cn("w-16 text-right", live && "text-live")}>
            {live ? <LiveDuration startedAt={live.startedAt} /> : meta.duration}
          </span>
          <span className="w-16 text-right">{live ? "" : meta.cost}</span>
        </div>
      )}
      {meta.tokens && !live && !meta.onToggle && (
        <span className="text-[0.6875rem] leading-4 whitespace-nowrap text-muted-foreground/80">
          {meta.tokens}
        </span>
      )}
      {meta.tokens && !live && meta.onToggle && (
        <button
          type="button"
          onClick={meta.onToggle}
          aria-expanded={meta.open}
          className="-mr-1 inline-flex items-center gap-0.5 rounded-sm pl-1 text-[0.6875rem] leading-4 whitespace-nowrap text-muted-foreground/80 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {meta.tokens}
          <ChevronRightIcon
            className={cn(
              "size-3 transition-transform",
              meta.open && "rotate-90"
            )}
          />
        </button>
      )}
      {live && (
        <span className="shimmer text-[0.6875rem] leading-4 text-live">
          {live.word}
        </span>
      )}
    </div>
  )
}

/** The same facts in one line, for a transcript too narrow for the column. */
function InlineMeta({ meta }: { meta: Meta }) {
  const { live } = meta
  const bits = live
    ? [live.word]
    : meta.waiting
      ? ["waiting"]
      : [meta.duration, meta.cost, meta.tokens].filter(Boolean)
  if (bits.length === 0) return null
  return (
    <div
      className={cn(
        "mt-1 text-xs leading-5 text-muted-foreground num @xl/tr:hidden",
        live && "text-live",
        meta.waiting && "text-attn"
      )}
    >
      {live && live.startedAt !== null && (
        <>
          <LiveDuration startedAt={live.startedAt} />
          {" · "}
        </>
      )}
      {bits.join(" · ")}
    </div>
  )
}

function StepShell({
  n,
  meta,
  children,
  below,
}: {
  n?: number
  meta: Meta
  children: React.ReactNode
  /** Shows under the content, in the content column. */
  below?: React.ReactNode
}) {
  return (
    <div
      data-slot="step"
      data-step={n}
      className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3 @xl/tr:grid-cols-[1.5rem_minmax(0,1fr)_8.5rem]"
    >
      <span className="pt-px text-right font-mono text-[0.6875rem] leading-5 text-muted-foreground/70 num select-none">
        {n}
      </span>
      <div className="min-w-0">
        {children}
        {below}
        <InlineMeta meta={meta} />
      </div>
      <div className="hidden @xl/tr:block">
        <StepMeta meta={meta} />
      </div>
    </div>
  )
}

/** What a model call read and wrote. Opens from the token line of the step. */
function TokenCounts({ step }: { step: StreamStep }) {
  const { tokens } = step
  if (tokens === null) return null
  const input =
    tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheCreationTokens
  return (
    <dl className="mt-2.5 grid grid-cols-[4rem_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border bg-subtle px-3 py-2.5 text-xs leading-5 text-muted-foreground">
      <dt>Input</dt>
      <dd>
        <span className="text-foreground num">
          {formatCount(input)} tokens.
        </span>{" "}
        The system prompt, the task and every earlier step.
        {tokens.cacheReadTokens > 0 && (
          <>
            {" "}
            <span className="num">
              {formatCount(tokens.cacheReadTokens)}
            </span>{" "}
            came from the cache.
          </>
        )}
      </dd>
      <dt>Output</dt>
      <dd>
        <span className="text-foreground num">
          {formatCount(tokens.outputTokens)} tokens.
        </span>{" "}
        {step.kind === "tool"
          ? "The call of this step."
          : step.kind === "thinking"
            ? "The thinking of this step."
            : "The text of this step."}
      </dd>
    </dl>
  )
}

function CopyAction({ text }: { text: string }) {
  const [copied, setCopied] = React.useState(false)
  React.useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={copied ? "Copied" : "Copy text"}
      className="text-muted-foreground"
      onClick={() => {
        navigator.clipboard?.writeText(text).catch(() => {})
        setCopied(true)
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  )
}

/* ------------------------------------------------------------------
   Step kinds
------------------------------------------------------------------ */

function IoBlock({
  label,
  value,
  destructive,
}: {
  label: string
  value: string
  destructive?: boolean
}) {
  return (
    <CodeBlock
      size="sm"
      variant={destructive ? "destructive" : "default"}
      className="bg-background"
    >
      <CodeBlockHeader>
        <CodeBlockTitle>{label}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={value} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap className="max-h-56">
        {value}
      </CodeBlockContent>
    </CodeBlock>
  )
}

function inputText(step: StreamStep): string | null {
  return step.input === null ? null : JSON.stringify(step.input, null, 2)
}

function ToolTitle({ step, verb }: { step: StreamStep; verb?: string }) {
  return (
    <TraceTitle>
      {verb && <span>{verb} </span>}
      <span className="font-mono text-[0.8125rem] font-medium text-foreground in-data-[status=error]:text-destructive">
        {step.toolName}
      </span>{" "}
      <span className="font-mono text-[0.8125rem]">
        {toolArgument(step.input)}
      </span>
    </TraceTitle>
  )
}

function fieldLabel(key: string): string {
  const words = key.replaceAll("_", " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function fieldValue(value: ApiJson): string {
  return typeof value === "string" ? value : JSON.stringify(value)
}

/** AI Elements: Confirmation. An Item outside Trace. */
function ApprovalCard({
  step,
  anchorRef,
}: {
  step: StreamStep
  anchorRef?: AnchorRef
}) {
  const approval = step.approval
  // The stored approval has the view of the tool. Before it comes, the card
  // shows the raw input.
  const fields =
    approval?.id != null
      ? approval.fields.map((field) => ({ key: field.label, ...field }))
      : Object.entries(approval?.input ?? {}).map(([key, value]) => ({
          key,
          label: fieldLabel(key),
          value: fieldValue(value),
        }))
  return (
    <div
      data-slot="approval-card"
      data-approval-card
      className="overflow-hidden rounded-xl border bg-card shadow-xs"
    >
      <Item size="sm" className="rounded-none border-0 px-3.5 pt-3 pb-2.5">
        <ItemMedia variant="icon" className="bg-attn-soft text-attn">
          <ShieldQuestionIcon />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{approval?.question ?? "Allow this call?"}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            <span className="font-mono text-[0.8125rem] text-foreground">
              {approval?.toolName ?? step.toolName}
            </span>{" "}
            · {approval?.effect || "The agent asks before it runs this tool."}
          </ItemDescription>
        </ItemContent>
      </Item>
      {fields.length > 0 && (
        <dl className="grid grid-cols-[minmax(3.5rem,max-content)_minmax(0,1fr)] gap-x-3 gap-y-2 border-t px-3.5 py-3 text-[0.8125rem] leading-5">
          {fields.map((field) => (
            <React.Fragment key={field.key}>
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="min-w-0 wrap-break-word whitespace-pre-wrap text-foreground">
                {field.value}
              </dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      {approval?.body && (
        <div className="border-t px-3.5 py-3 text-[0.8125rem] leading-5 wrap-break-word whitespace-pre-wrap text-foreground">
          {approval.body}
        </div>
      )}
      {approval?.reason && (
        <div className="border-t px-3.5 py-3 text-[0.8125rem] leading-5 text-muted-foreground">
          <span className="font-medium text-foreground">Why: </span>
          {approval.reason}
        </div>
      )}
      <div
        ref={anchorRef}
        data-slot="approval-actions"
        className="flex flex-wrap items-center justify-end gap-2 border-t bg-subtle px-3.5 py-2.5"
      >
        <span className="mr-auto text-xs text-muted-foreground">
          The run waits until you answer.
        </span>
        {/* T28: wire, on the approval routes of T26 */}
        <Button size="sm" variant="outline" disabled>
          Deny
        </Button>
        {/* T28: wire, on the approval routes of T26 */}
        <Button size="sm" disabled>
          Approve
        </Button>
      </div>
    </div>
  )
}

/** Custom: the retry buttons of a failed run, at its failed step. */
export function RetryCard({
  stepNumber,
  message,
  anchorRef,
}: {
  /** The failed step. Null when the run failed at no step. */
  stepNumber: number | null
  /** Why the run failed, when the step above does not show it. */
  message?: string | null
  anchorRef?: AnchorRef
}) {
  return (
    <Item
      variant="outline"
      size="sm"
      ref={anchorRef}
      data-slot="retry-actions"
      className="bg-card"
    >
      <ItemMedia variant="icon" className="bg-destructive/10 text-destructive">
        <RotateCcwIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          {stepNumber === null
            ? "The run failed"
            : `The run stopped at step ${stepNumber}`}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {message && <span className="block text-foreground">{message}</span>}
          {stepNumber !== null && stepNumber > 1
            ? `Steps 1 to ${stepNumber - 1} are kept. A retry from this step reuses them.`
            : "A retry starts the run again."}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {/* T28: wire, on the retry routes of T27 */}
        <Button size="sm" variant="outline" disabled>
          Retry from the start
        </Button>
        {stepNumber !== null && (
          // T28: wire, on the retry routes of T27
          <Button size="sm" disabled>
            Retry from step {stepNumber}
          </Button>
        )}
      </ItemActions>
    </Item>
  )
}

const STOPPED_VERB: Partial<Record<StreamStep["status"], string>> = {
  // The SDK keeps one deferred call of a turn. The model calls the others
  // again after the resume.
  dropped: "Dropped",
  stopped: "Stopped",
}

function showsError(step: StreamStep): boolean {
  return step.kind === "tool" && (step.status === "error" || step.isError)
}

function ToolStep({
  step,
  waiting,
  anchorRef,
}: {
  step: StreamStep
  waiting: boolean
  anchorRef?: AnchorRef
}) {
  const tool = step.toolName ?? "tool"
  const input = inputText(step)
  if (waiting) return <ApprovalCard step={step} anchorRef={anchorRef} />
  if (step.status === "running") {
    return (
      <Trace>
        <TraceLine status="running">
          <TraceIcon>{toolIcon(tool)}</TraceIcon>
          <ToolTitle step={step} verb="Running" />
        </TraceLine>
      </Trace>
    )
  }
  if (showsError(step)) {
    // AI Elements: Tool with status error, and Stack Trace.
    return (
      <Trace>
        <TraceCollapsible defaultOpen>
          <TraceCollapsibleTrigger>
            <TraceLine status="error">
              <TraceIcon>
                <CircleXIcon />
              </TraceIcon>
              <ToolTitle step={step} verb="Failed" />
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="flex flex-col gap-2">
            {step.output && (
              <div className="rounded-md bg-muted p-3 font-mono text-xs leading-5">
                <p className="wrap-break-word whitespace-pre-wrap text-destructive">
                  {step.output}
                </p>
              </div>
            )}
            {input && <IoBlock label="Input" value={input} />}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    )
  }
  const result = toolResultLine(step.output)
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>{toolIcon(tool)}</TraceIcon>
            <ToolTitle step={step} verb={STOPPED_VERB[step.status]} />
            {result && (
              <TraceDescription className="hidden @md/tr:inline">
                {result}
              </TraceDescription>
            )}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          {input && <IoBlock label="Input" value={input} />}
          {step.output !== null && (
            <IoBlock label="Output" value={step.output} />
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

/** AI Elements: Reasoning. Open while the model thinks, then one line. */
function ThinkingStep({ step }: { step: StreamStep }) {
  const running = step.status === "running"
  const [open, setOpen] = React.useState<boolean>()
  return (
    <Trace>
      <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine status={running ? "running" : undefined}>
            <TraceIcon>
              {running ? (
                <LoaderCircleIcon className="animate-spin" />
              ) : (
                <BrainIcon />
              )}
            </TraceIcon>
            <TraceTitle>
              <span className="font-medium text-foreground">
                {running ? "Thinking" : "Thought"}
              </span>
              {!running && <span className="ml-2">{step.text}</span>}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="whitespace-pre-wrap">
          {step.text}
          {running && <span className="caret" />}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

/** AI Elements: Message with plain text. The text grows while it streams. */
function TextStep({ step }: { step: StreamStep }) {
  const streaming = step.status === "running"
  return (
    <Message>
      <MessageContent className="gap-1.5">
        <p className="text-sm leading-6 wrap-break-word whitespace-pre-wrap text-foreground">
          {step.text}
          {streaming && <span className="caret" />}
        </p>
        {!streaming && step.text !== "" && (
          <MessageFooter className="absolute -bottom-6 -left-1.5 z-10 h-6 rounded-md bg-background px-0 opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100">
            <CopyAction text={step.text} />
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  )
}

const LIVE_WORD: Record<StreamStep["kind"], string> = {
  text: "streaming",
  thinking: "streaming",
  tool: "running",
}

/** One step of the run: a model text, a thinking block or a tool call. */
export const StepRow = React.memo(function StepRow({
  step,
  waiting,
  failure,
  anchorRef,
}: {
  step: StreamStep
  /** The step holds a call that waits for the answer of the owner. */
  waiting: boolean
  /** Set when the run failed at this step, with the reason of the run row. */
  failure: { message: string | null } | null
  anchorRef?: AnchorRef
}) {
  const [open, setOpen] = React.useState(false)
  const tokens = stepTokenLabel(step.tokens)
  const live = step.status === "running" && !waiting
  const meta: Meta = {
    live: live
      ? { startedAt: step.startedAt, word: LIVE_WORD[step.kind] }
      : undefined,
    waiting,
    duration:
      step.durationMs === null ? "" : formatStepDuration(step.durationMs),
    cost: formatStepCost(step.costUsd),
    tokens: tokens?.text ?? "",
    // Only the first block of a model call holds what the call read.
    onToggle:
      tokens !== null && tokens.input > 0
        ? () => setOpen((v) => !v)
        : undefined,
    open,
  }
  return (
    <StepShell
      n={step.step}
      meta={meta}
      below={
        <>
          {open && !live && <TokenCounts step={step} />}
          {failure && (
            <div className="mt-2.5">
              <RetryCard
                stepNumber={step.step}
                // A failed tool call shows its own error above the card.
                message={showsError(step) ? null : failure.message}
                anchorRef={anchorRef}
              />
            </div>
          )}
        </>
      }
    >
      {step.kind === "text" && <TextStep step={step} />}
      {step.kind === "thinking" && <ThinkingStep step={step} />}
      {step.kind === "tool" && (
        <ToolStep step={step} waiting={waiting} anchorRef={anchorRef} />
      )}
    </StepShell>
  )
})

const plural = (count: number, one: string, many: string) =>
  count === 1 ? one : many

function GroupLineRow({ line }: { line: GroupLine }) {
  if (line.kind === "tool") {
    return (
      <TraceLine>
        <TraceIcon>{toolIcon(line.toolName)}</TraceIcon>
        <TraceTitle>
          Called{" "}
          <span className="font-mono text-[0.8125rem]">{line.toolName}</span>{" "}
          {line.count} {plural(line.count, "time", "times")}
        </TraceTitle>
        <TraceDescription>
          {formatStepDuration(line.durationMs)}
        </TraceDescription>
      </TraceLine>
    )
  }
  if (line.kind === "steer") {
    return (
      <TraceLine>
        <TraceIcon>
          <CornerDownLeftIcon />
        </TraceIcon>
        <TraceTitle>
          You sent {line.count} {plural(line.count, "message", "messages")}
        </TraceTitle>
      </TraceLine>
    )
  }
  return (
    <TraceLine>
      <TraceIcon>
        {line.kind === "thinking" ? <BrainIcon /> : <PenLineIcon />}
      </TraceIcon>
      <TraceTitle>
        {line.kind === "thinking"
          ? `Thought ${line.count} ${plural(line.count, "time", "times")}`
          : `Wrote ${line.count} ${plural(line.count, "model turn", "model turns")}`}
      </TraceTitle>
      <TraceDescription>{formatStepDuration(line.durationMs)}</TraceDescription>
    </TraceLine>
  )
}

/**
 * AI Elements: Chain of Thought. The earlier steps of a long run as one
 * line. It opens into a summary, and from there into the steps themselves.
 */
export function GroupRow({
  group,
  onUnfold,
}: {
  group: StepGroup
  onUnfold: () => void
}) {
  const meta: Meta = {
    duration: formatStepDuration(group.durationMs),
    cost: formatStepCost(group.costUsd),
    tokens: group.tokens > 0 ? `${formatCount(group.tokens)} tokens` : "",
  }
  return (
    <StepShell meta={meta}>
      <Trace>
        <TraceCollapsible>
          <TraceCollapsibleTrigger>
            <TraceLine>
              <TraceIcon>
                <CircleCheckIcon />
              </TraceIcon>
              <TraceTitle>
                <span className="font-medium text-foreground">
                  Steps {group.first} to {group.last}
                </span>
              </TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent keepMounted>
            <Trace>
              {group.lines.map((line) => (
                <GroupLineRow
                  key={line.kind === "tool" ? line.toolName : line.kind}
                  line={line}
                />
              ))}
              <button type="button" onClick={onUnfold}>
                <TraceLine>
                  <TraceIcon>
                    <UnfoldVerticalIcon />
                  </TraceIcon>
                  <TraceTitle>Show each step</TraceTitle>
                </TraceLine>
              </button>
            </Trace>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    </StepShell>
  )
}

/** AI Elements: Marker. A line that says where the run started or ended. */
export function MarkerRow({ text }: { text: string }) {
  return (
    <Marker variant="separator" className="text-xs">
      <MarkerContent>{text}</MarkerContent>
    </Marker>
  )
}

/** The task of the run, or a message that the owner steered in. */
export function UserRow({ text, note }: { text: string; note?: string }) {
  return (
    <Message align="end">
      <MessageContent>
        <Bubble align="end" variant="muted">
          <BubbleContent>{text}</BubbleContent>
        </Bubble>
      </MessageContent>
      {note !== undefined && (
        <MessageFooter className="font-normal">{note}</MessageFooter>
      )}
    </Message>
  )
}

/** The line that shows while the agent works on its next step. AI Elements: shimmer on a Trace line. */
export function ThinkingLine({ n }: { n?: number }) {
  return (
    <div className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3">
      <span className="pt-px text-right font-mono text-[0.6875rem] leading-5 text-muted-foreground/70 num">
        {n}
      </span>
      <Trace>
        <TraceLine status="running">
          <TraceIcon>
            <LoaderCircleIcon className="animate-spin" />
          </TraceIcon>
          <TraceTitle>Thinking</TraceTitle>
        </TraceLine>
      </Trace>
    </div>
  )
}
