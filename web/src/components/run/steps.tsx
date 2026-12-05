import * as React from "react"
import {
  BotIcon,
  CircleXIcon,
  DatabaseIcon,
  ExternalLinkIcon,
  FilePenLineIcon,
  GitPullRequestArrowIcon,
  GlobeIcon,
  LoaderCircleIcon,
  MailIcon,
  SearchIcon,
  SquareTerminalIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react"

import type { ResultLink } from "@/api/view"
import { cn } from "@/lib/utils"
import type { StreamStep } from "@/api/sse"
import { commandLine, commandOf, diffView, terminalView } from "@/api/steps"
import {
  agentCall,
  bashView,
  builtinArgument,
  builtinDiff,
  isBuiltinStep,
} from "@/api/builtin-steps"
import {
  formatStepDuration,
  toolArgument,
  toolResultLine,
} from "@/api/transcript"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { buttonVariants } from "@/components/ui/button"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block"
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
import { ApprovalCard } from "./approval-card"
import { DiffBlock, DiffCounts } from "./diff-block"
import type { AnchorRef } from "./pinned-bar"
import { TerminalBlock, TerminalEndNote } from "./terminal-block"

export function toolIcon(tool: string) {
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
export function stepIcon(step: StreamStep) {
  if (step.format === "terminal") return <SquareTerminalIcon />
  if (step.format === "diff") return <FilePenLineIcon />
  return toolIcon(step.toolName ?? "tool")
}

/** The clock of a step that runs now. */
export function LiveDuration({ startedAt }: { startedAt: number | null }) {
  const elapsed = useElapsedMs(startedAt)
  return elapsed === null ? null : formatStepDuration(elapsed)
}

/* ------------------------------------------------------------------
   Step kinds
------------------------------------------------------------------ */

export function IoBlock({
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

export function inputText(step: StreamStep): string | null {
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

const STOPPED_VERB: Partial<Record<StreamStep["status"], string>> = {
  // The SDK keeps one deferred call of a turn. The model calls the others
  // again after the resume.
  dropped: "Dropped",
  stopped: "Stopped",
}

export function showsError(step: StreamStep): boolean {
  // A failed command of `claude` is a result with an exit code, or a
  // command that it stopped or moved to the background: its terminal block
  // shows it. A call that `claude` refused, as `<tool_use_error>`, has no
  // such end, so it shows as an error.
  if (
    isBuiltinStep(step) &&
    step.format === "terminal" &&
    step.output !== null
  ) {
    return step.isError && bashView(step).end.kind === "unknown"
  }
  return step.kind === "tool" && (step.status === "error" || step.isError)
}

/** What the model got when a call failed, and why the run failed there. */
export function CallError({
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

export function ToolStep({
  step,
  card,
  failureMessage,
  anchorRef,
}: {
  step: StreamStep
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
            startedAt={step.callStartedAt}
            limitSec={step.limitSec}
          />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

/**
 * The link of the result of a run (M4 8, E4), such as its pull request. It
 * opens in a new tab, so the run stays open.
 */
export function ResultLinkButton({
  link,
  className,
}: {
  link: ResultLink
  className?: string
}) {
  // Not a Button: Base UI would give the link the role of a button.
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noreferrer"
      data-result-link
      className={cn(
        buttonVariants({ variant: "outline", size: "sm" }),
        "gap-2 px-3",
        className
      )}
    >
      {link.open}
      <ExternalLinkIcon aria-hidden className="text-muted-foreground" />
      <span className="sr-only">, opens in a new tab</span>
    </a>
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
