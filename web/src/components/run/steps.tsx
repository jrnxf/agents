import * as React from "react"
import { Link } from "@tanstack/react-router"
import {
  BotIcon,
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleXIcon,
  CopyIcon,
  CornerDownLeftIcon,
  DatabaseIcon,
  ExternalLinkIcon,
  FilePenLineIcon,
  GitPullRequestArrowIcon,
  GlobeIcon,
  LoaderCircleIcon,
  MailIcon,
  PenLineIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldCheckIcon,
  ShieldQuestionIcon,
  ShieldXIcon,
  SquareTerminalIcon,
  UnfoldVerticalIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react"

import type { ResultLink } from "@/api/view"
import { cn } from "@/lib/utils"
import type { ApiJson } from "@platform/http/api-types"
import type { StreamStep } from "@/api/sse"
import { failureView, type RunFailure } from "@/api/failure"
import { commandLine, commandOf, diffView, terminalView } from "@/api/steps"
import {
  agentCall,
  bashView,
  builtinArgument,
  builtinDiff,
  isBuiltinStep,
} from "@/api/builtin-steps"
import {
  formatCount,
  formatStepCost,
  formatStepDuration,
  stepTokenLabel,
  toolArgument,
  toolResultLine,
  type ApprovalCardState,
  type GroupLine,
  type StepGroup,
  type SubagentStep,
} from "@/api/transcript"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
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
import { useElapsedMs } from "@/hooks/use-elapsed-ms"
import { CodeSpans } from "./code-spans"
import { useRunControls } from "./controls"
import { DiffBlock, DiffCounts } from "./diff-block"
import type { AnchorRef } from "./pinned-bar"
import { TerminalBlock, TerminalEndNote } from "./terminal-block"

function toolIcon(tool: string) {
  if (tool === "Agent") return <BotIcon />
  if (tool.includes("search")) return <SearchIcon />
  if (tool.startsWith("fetch") || tool.startsWith("rss")) return <GlobeIcon />
  if (tool.startsWith("memory") || tool.startsWith("kv"))
    return <DatabaseIcon />
  if (tool.startsWith("github")) return <GitPullRequestArrowIcon />
  if (tool.startsWith("ci")) return <WorkflowIcon />
  if (tool.startsWith("mail")) return <MailIcon />
  return <WrenchIcon />
}

// A step with a block has the icon of its block. The format of the tool
// picks it, as it picks the block (M4 8, E1).
function stepIcon(step: StreamStep) {
  if (step.format === "terminal") return <SquareTerminalIcon />
  if (step.format === "diff") return <FilePenLineIcon />
  return toolIcon(step.toolName ?? "tool")
}

/** The clock of a step that runs now. */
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
          {/* The word of a live step sits beside its time (M4 8, E2). */}
          <span className={cn("w-16 text-right", live && "shimmer text-live")}>
            {live ? live.word : meta.cost}
          </span>
        </div>
      )}
      {meta.tokens && !live && !meta.onToggle && (
        <span className="text-[0.6875rem] leading-4 whitespace-nowrap text-muted-foreground">
          {meta.tokens}
        </span>
      )}
      {meta.tokens && !live && meta.onToggle && (
        <button
          type="button"
          onClick={meta.onToggle}
          aria-expanded={meta.open}
          className="-mr-1 inline-flex items-center gap-0.5 rounded-sm pl-1 text-[0.6875rem] leading-4 whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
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
      <span className="pt-px text-right font-mono text-[0.6875rem] leading-5 text-muted-foreground num select-none">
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

function CopyAction({
  text,
  label = "Copy text",
}: {
  text: string
  label?: string
}) {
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
      aria-label={copied ? "Copied" : label}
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

function ToolTitle({
  step,
  verb,
  argument = builtinArgument(step.toolName, step.input) ??
    toolArgument(step.input),
}: {
  step: StreamStep
  verb?: string
  /** What shows after the tool name. The first plain input value if not set. */
  argument?: string
}) {
  // An Agent call names its subagent, then its task in plain text.
  const agent = step.toolName === "Agent" ? agentCall(step.input) : null
  return (
    <TraceTitle>
      {verb && <span>{verb} </span>}
      <span className="font-mono text-[0.8125rem] font-medium text-foreground in-data-[status=error]:text-destructive">
        {step.toolName}
      </span>{" "}
      {agent === null ? (
        <span className="font-mono text-[0.8125rem]">{argument}</span>
      ) : (
        <>
          {agent.name !== null && (
            <span className="font-mono text-[0.8125rem]">{agent.name} </span>
          )}
          <span>{agent.task}</span>
        </>
      )}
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
            toggleClassName
          )}
        >
          {open ? "Show less" : `Show ${more} more lines`}
        </button>
      )}
    </>
  )
}

/**
 * AI Elements: Confirmation. An Item outside Trace. The card has the
 * buttons while its call waits, and then the answer of the owner until the
 * run goes on.
 */
function ApprovalCard({
  step,
  anchorRef,
}: {
  step: StreamStep
  anchorRef?: AnchorRef
}) {
  const controls = useRunControls()
  const approval = step.approval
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
  const hasFacts = fields.length > 0 || !!approval?.body || !!approval?.reason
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
          className={
            state === "pending"
              ? "bg-attn-soft text-attn"
              : "bg-muted text-muted-foreground"
          }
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
            <span className="font-mono text-[0.8125rem] text-foreground">
              {approval?.toolName ?? step.toolName}
            </span>{" "}
            · {approval?.effect || "The agent asks before it runs this tool."}
          </ItemDescription>
        </ItemContent>
      </Item>
      {hasFacts && (
        <dl className="grid grid-cols-[minmax(3.5rem,max-content)_minmax(0,1fr)] gap-x-3 gap-y-2 border-t px-3.5 py-3 text-[0.8125rem] leading-5">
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
function AnswerError({ approvalId }: { approvalId: string }) {
  const { answerError } = useRunControls()
  if (answerError?.approvalId !== approvalId) return null
  return (
    <p role="alert" className="mt-2 text-xs leading-5 text-destructive">
      {answerError.message}
    </p>
  )
}

/** What the end card of a failed run needs, beside the failure itself. */
export type FailureContext = {
  failure: RunFailure
  /** The step of the last text of the model, or null when it has none. */
  saidAt: number | null
  agentId: string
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

const STOPPED_VERB: Partial<Record<StreamStep["status"], string>> = {
  // The SDK keeps one deferred call of a turn. The model calls the others
  // again after the resume.
  dropped: "Dropped",
  stopped: "Stopped",
}

function showsError(step: StreamStep): boolean {
  // A failed command of `claude` is a result with an exit code: its terminal
  // block shows it.
  if (
    isBuiltinStep(step) &&
    step.format === "terminal" &&
    step.output !== null
  ) {
    return false
  }
  return step.kind === "tool" && (step.status === "error" || step.isError)
}

/** The clock of one step of a subagent: its time only (M4 8, E6). */
function SubagentTime({ step }: { step: StreamStep }) {
  const live = step.status === "running"
  // A text step of a subagent ends when it starts: "0.0s" says nothing.
  const shown = step.durationMs !== null && step.durationMs >= 50
  return (
    <span
      className={cn(
        "text-xs leading-5 whitespace-nowrap num",
        live ? "text-live" : "text-muted-foreground"
      )}
    >
      {live ? (
        <LiveDuration startedAt={step.startedAt} />
      ) : shown ? (
        formatStepDuration(step.durationMs ?? 0)
      ) : null}
    </span>
  )
}

/**
 * The steps of a subagent, on the rail of its Agent call (M4 8, E6). Each
 * step opens as a step of the main loop does. The Agent step holds the
 * total time and cost, so a step here shows its time only.
 */
function SubagentRows({ steps }: { steps: SubagentStep[] }) {
  return steps.map(({ step, subagent }) => (
    <div
      key={step.step}
      data-slot="subagent-step"
      data-step={step.step}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3"
    >
      <div className="min-w-0">
        <StepBody
          step={step}
          subagent={subagent}
          card={false}
          failureMessage={null}
        />
      </div>
      <SubagentTime step={step} />
    </div>
  ))
}

/** What the model got when a call failed, and why the run failed there. */
function CallError({
  failureMessage,
  output,
}: {
  failureMessage: string | null
  output: string | null
}) {
  if (!failureMessage && !output) return null
  return (
    <div className="flex flex-col gap-2 rounded-md bg-muted p-3 font-mono text-xs leading-5 wrap-break-word whitespace-pre-wrap">
      {/* The error of the tool is the reason of the run. The model gets
          only the result below it. */}
      {failureMessage && <p className="text-destructive">{failureMessage}</p>}
      {output && (
        <p
          className={
            failureMessage ? "text-muted-foreground" : "text-destructive"
          }
        >
          {output}
        </p>
      )}
    </div>
  )
}

/**
 * An Agent call with the steps of its subagent (M4 8, E6). Open while the
 * subagent works, so its steps show as they come.
 */
function AgentStep({
  step,
  subagent,
  failureMessage,
}: {
  step: StreamStep
  subagent: SubagentStep[]
  failureMessage: string | null
}) {
  const running = step.status === "running"
  const failed = showsError(step)
  const [open, setOpen] = React.useState<boolean>()
  const count = subagent.length
  return (
    <Trace>
      <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine
            status={running ? "running" : failed ? "error" : undefined}
          >
            <TraceIcon>{failed ? <CircleXIcon /> : <BotIcon />}</TraceIcon>
            <ToolTitle
              step={step}
              verb={
                running
                  ? "Running"
                  : failed
                    ? "Failed"
                    : STOPPED_VERB[step.status]
              }
            />
            <TraceDescription>
              {running
                ? `step ${count}`
                : `${count} ${plural(count, "step", "steps")}`}
            </TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-3">
          {failed && (
            <CallError failureMessage={failureMessage} output={step.output} />
          )}
          <SubagentRows steps={subagent} />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

function ToolStep({
  step,
  subagent,
  card,
  failureMessage,
  anchorRef,
}: {
  step: StreamStep
  /** The steps of the subagent of an Agent call. */
  subagent: SubagentStep[]
  /** The call shows its approval card. */
  card: boolean
  /** Why the run failed, when it failed at this call. */
  failureMessage: string | null
  anchorRef?: AnchorRef
}) {
  const input = inputText(step)
  if (card) return <ApprovalCard step={step} anchorRef={anchorRef} />
  if (step.approval?.state === "cancelled") {
    // The run ended while the call waited, so the call never ran.
    return (
      <Trace>
        <TraceCollapsible>
          <TraceCollapsibleTrigger>
            <TraceLine>
              <TraceIcon>{stepIcon(step)}</TraceIcon>
              <ToolTitle step={step} verb="Not run" />
              <TraceDescription>
                the run ended before your answer
              </TraceDescription>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="flex flex-col gap-2">
            {input && <IoBlock label="Input" value={input} />}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    )
  }
  if (step.approval?.state === "denied") {
    // The owner said no. That is an answer and not a failure, so the line
    // is quiet. It opens to what the model got.
    const note = step.approval.note
    return (
      <Trace>
        <TraceCollapsible>
          <TraceCollapsibleTrigger>
            <TraceLine>
              <TraceIcon>{stepIcon(step)}</TraceIcon>
              <ToolTitle step={step} verb="Denied" />
              <TraceDescription>you denied this call</TraceDescription>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="flex flex-col gap-2">
            {input && <IoBlock label="Input" value={input} />}
            {step.output !== null ? (
              <IoBlock label="Output" value={step.output} />
            ) : (
              // A dropped call gets no result. The model reads the denial
              // when it makes the call again.
              note && <IoBlock label="Your note" value={note} />
            )}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    )
  }
  if (step.toolName === "Agent" && subagent.length > 0) {
    return (
      <AgentStep
        step={step}
        subagent={subagent}
        failureMessage={failureMessage}
      />
    )
  }
  // A command shows in its terminal block from its start: live, then with
  // its result, and with what came when the run ended before it. A failed
  // call and a dropped call have no command result, so they show as any tool.
  if (
    step.format === "terminal" &&
    !showsError(step) &&
    (step.output !== null ||
      step.status === "running" ||
      step.status === "stopped")
  ) {
    return <TerminalStep step={step} />
  }
  if (step.status === "running") {
    const line = (
      <TraceLine status="running">
        <TraceIcon>{stepIcon(step)}</TraceIcon>
        <ToolTitle step={step} verb="Running" />
      </TraceLine>
    )
    // Any tool can send output while it runs (M4 6.4).
    return step.liveOutput === null ? (
      <Trace>{line}</Trace>
    ) : (
      <Trace>
        <TraceCollapsible defaultOpen>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="flex flex-col gap-2">
            <IoBlock label="Output so far" value={step.liveOutput} />
          </TraceCollapsibleContent>
        </TraceCollapsible>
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
            <CallError failureMessage={failureMessage} output={step.output} />
            {input && <IoBlock label="Input" value={input} />}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    )
  }
  // A result that is not a diff, as "nothing changed", shows as plain text.
  // An Edit or Write of `claude` has no diff in its result: it comes from
  // the input.
  const builtin =
    step.format === "diff" && isBuiltinStep(step) ? builtinDiff(step) : null
  const diff = builtin?.view ?? (step.format === "diff" ? diffView(step) : null)
  // The result of an Agent call starts with the hand-back frame of `claude`,
  // not with the reply of the subagent, so its line shows no result.
  const result = step.toolName === "Agent" ? "" : toolResultLine(step.output)
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>{stepIcon(step)}</TraceIcon>
            <ToolTitle step={step} verb={STOPPED_VERB[step.status]} />
            {diff !== null ? (
              <TraceDescription>
                <DiffCounts view={diff} className="text-xs" />
              </TraceDescription>
            ) : (
              result && (
                <TraceDescription className="hidden @md/tr:inline">
                  {result}
                </TraceDescription>
              )
            )}
            {step.reused && <ReusedChip />}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          {diff !== null && step.output !== null ? (
            <DiffBlock view={diff} text={builtin?.text ?? step.output} />
          ) : (
            <>
              {input && <IoBlock label="Input" value={input} />}
              {step.output !== null && (
                <IoBlock label="Output" value={step.output} />
              )}
            </>
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

function ReusedChip() {
  return (
    <TraceDescription className="rounded-full border px-1.5 text-[0.6875rem] leading-4">
      reused
    </TraceDescription>
  )
}

/**
 * A call of a tool with the terminal format (M4 8, E1 and E2). Open while
 * the command runs, so its output shows as it comes, then one line with how
 * the command ended.
 */
function TerminalStep({ step }: { step: StreamStep }) {
  const running = step.status === "running"
  const [open, setOpen] = React.useState<boolean>()
  const view = isBuiltinStep(step) ? bashView(step) : terminalView(step)
  return (
    <Trace>
      <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine status={running ? "running" : undefined}>
            <TraceIcon>{stepIcon(step)}</TraceIcon>
            <ToolTitle
              step={step}
              verb={running ? "Running" : STOPPED_VERB[step.status]}
              argument={commandLine(commandOf(step.input))}
            />
            <TraceDescription className="font-mono text-xs empty:hidden">
              <TerminalEndNote end={view.end} />
            </TraceDescription>
            {step.reused && <ReusedChip />}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <TerminalBlock
            view={view}
            startedAt={step.startedAt}
            limitSec={step.limitSec}
          />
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
              {!running && step.text !== "" && (
                <span className="ml-2">{step.text}</span>
              )}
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
          <CodeSpans text={step.text} />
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

const noSteps: SubagentStep[] = []

/** The content of a step: a model text, a thinking block or a tool call. */
function StepBody({
  step,
  subagent,
  card,
  failureMessage,
  anchorRef,
}: {
  step: StreamStep
  subagent: SubagentStep[]
  card: boolean
  failureMessage: string | null
  anchorRef?: AnchorRef
}) {
  if (step.kind === "text") return <TextStep step={step} />
  if (step.kind === "thinking") return <ThinkingStep step={step} />
  return (
    <ToolStep
      step={step}
      subagent={subagent}
      card={card}
      failureMessage={failureMessage}
      anchorRef={anchorRef}
    />
  )
}

/** One step of the run: a model text, a thinking block or a tool call. */
export const StepRow = React.memo(function StepRow({
  step,
  subagent = noSteps,
  card,
  failure,
  anchorRef,
}: {
  step: StreamStep
  /** The steps of the subagent of an Agent call (M4 8, E6). */
  subagent?: SubagentStep[]
  /** Set when the step shows the approval card of its call. */
  card: ApprovalCardState | null
  /** Set when the run failed at this step. */
  failure: FailureContext | null
  anchorRef?: AnchorRef
}) {
  const [open, setOpen] = React.useState(false)
  const tokens = stepTokenLabel(step.tokens)
  // A call that the owner denied, or that the end of the run cancelled, does
  // not run, also before the stream says so.
  const answer = step.approval?.state
  const live =
    step.status === "running" &&
    card === null &&
    answer !== "denied" &&
    answer !== "cancelled"
  const meta: Meta = {
    live: live
      ? { startedAt: step.startedAt, word: LIVE_WORD[step.kind] }
      : undefined,
    waiting: card === "open",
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
          {step.approval?.id != null && (
            <AnswerError approvalId={step.approval.id} />
          )}
          {failure && (
            <div className="mt-2.5">
              <RetryCard
                failure={{ ...failure.failure, step: step.step }}
                // A failed tool call shows its own error above the card.
                showMessage={!showsError(step)}
                saidAt={failure.saidAt}
                agentId={failure.agentId}
                anchorRef={anchorRef}
              />
            </div>
          )}
        </>
      }
    >
      <StepBody
        step={step}
        subagent={subagent}
        card={card !== null}
        failureMessage={
          failure === null ? null : failureView(failure.failure).stepError
        }
        anchorRef={anchorRef}
      />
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

/**
 * Custom: the end card of a run whose result has a link (M4 8, E4). The
 * link opens in a new tab, so the run stays open.
 */
export function ResultCard({
  sentence,
  meta,
  link,
}: {
  sentence: string
  meta: string
  link: ResultLink
}) {
  return (
    <div
      data-slot="result-card"
      className="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl border bg-card px-3.5 py-3"
    >
      <span className="min-w-48 flex-1">
        <span className="block text-[0.8125rem] leading-5 font-medium wrap-break-word text-foreground">
          <CodeSpans text={sentence} />
        </span>
        <span className="block text-xs leading-5 text-muted-foreground num">
          {meta}
        </span>
      </span>
      {/* Not a Button: Base UI would give the link the role of a button. */}
      <a
        href={link.url}
        target="_blank"
        rel="noreferrer"
        data-result-link
        className={cn(
          buttonVariants({ variant: "outline", size: "sm" }),
          "gap-2 px-3"
        )}
      >
        {link.open}
        <ExternalLinkIcon aria-hidden className="text-muted-foreground" />
        <span className="sr-only">, opens in a new tab</span>
      </a>
    </div>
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
      <span className="pt-px text-right font-mono text-[0.6875rem] leading-5 text-muted-foreground num">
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
