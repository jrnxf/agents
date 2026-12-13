import {
  agentCall,
  callArgument,
  callSummary,
  commandLine,
  commandOf,
  formatStepDuration,
  toolResultLine,
  type CallGroup,
  type StreamStep,
  type SubagentEntry,
} from "@jrnxf/agents/chat/client"
import * as React from "react"

import { CallDetail, callDiff, callTerminal, inTerminal } from "./call-detail"
import { useOpenCall } from "./call-sheet"
import { CodeSpans } from "./code-spans"
import { DiffCounts } from "./diff-block"
import {
  CallError,
  IoBlock,
  inputText,
  showsError,
  stepIcon,
  toolIcon,
} from "./steps"
import { TerminalEndNote } from "./terminal-block"
import {
  Tool,
  ToolContent,
  ToolHeader,
  type ToolState,
} from "@/components/ai/tool"
import { useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

/** The state of one call, in the words of AI Elements. */
export function stepState(step: StreamStep): ToolState {
  if (step.approval?.state === "denied") return "output-denied"
  if (step.approval?.state === "cancelled") return "output-cancelled"
  if (step.status === "running") return "input-available"
  if (showsError(step)) return "output-error"
  if (step.status === "stopped" || step.status === "dropped") {
    return "output-stopped"
  }
  return "output-available"
}

/** The state of the calls of one tool in a turn. */
export function groupState(group: CallGroup): ToolState {
  const [only] = group.steps
  if (group.steps.length === 1 && only !== undefined) return stepState(only)
  if (group.running > 0) return "input-available"
  if (group.errors > 0) return "output-error"
  if (group.ok === 0 && group.stopped > 0) return "output-stopped"
  return "output-available"
}

/** The icon of a call in the timeline: its tool, or a cross when it failed. */
export function groupIcon(group: CallGroup) {
  const [only] = group.steps
  return group.steps.length === 1 && only !== undefined
    ? stepIcon(only)
    : toolIcon(group.toolName)
}

const PILL: Partial<Record<StreamStep["status"], string>> = {
  // The SDK keeps one deferred call of a turn. The model calls the others
  // again after the resume.
  dropped: "Dropped",
  stopped: "Stopped",
}

function pillOf(step: StreamStep): string | undefined {
  if (step.approval?.state === "denied") return undefined
  if (step.approval?.state === "cancelled") return undefined
  if (showsError(step)) return "Failed"
  return PILL[step.status] ?? (step.reused ? "reused" : undefined)
}

const VERB: Partial<Record<ToolState, string>> = {
  "output-denied": "Denied",
  "output-cancelled": "Not run",
}

const NOTE: Partial<Record<ToolState, string>> = {
  "output-denied": "you denied this call",
  "output-cancelled": "the run ended before your answer",
}

/** The calls of a subagent, as its Agent line counts them. */
function subagentCount(group: CallGroup, running: boolean): string {
  const count = group.subagent.filter((e) => e.kind === "call").length
  if (count === 0) return running ? "starting" : ""
  if (running) return `call ${count}`
  return count === 1 ? "1 call" : `${count} calls`
}

/** A step of a subagent that is not a call: what it wrote or thought. */
function SubagentWords({ step }: { step: StreamStep }) {
  const text = step.text.trim()
  const running = step.status === "running"
  if (text === "" && !running) return null
  return (
    <p
      data-slot="subagent-step"
      data-step={step.step}
      className={cn(
        "py-0.5 text-[0.8125rem] leading-5 wrap-break-word whitespace-pre-wrap",
        step.kind === "thinking"
          ? "text-muted-foreground italic"
          : "text-foreground/90",
      )}
    >
      <CodeSpans text={text} />
      {running && <span className="caret" />}
    </p>
  )
}

/**
 * The steps of a subagent, on the rail of its Agent call. Each call opens
 * as a call of the main model does. A subagent of a subagent is one more
 * rail.
 */
function SubagentRail({ entries }: { entries: SubagentEntry[] }) {
  if (entries.length === 0) return null
  return (
    <div
      data-slot="subagent-rail"
      className="ml-[calc(0.4375rem-0.5px)] flex flex-col gap-0.5 border-l pl-[calc(0.9375rem-0.5px)]"
    >
      {entries.map((entry) =>
        entry.kind === "call" ? (
          <div
            key={entry.group.id}
            data-slot="subagent-step"
            data-step={entry.group.steps[0]?.step}
          >
            <ChatTool group={entry.group} failureMessage={null} icon />
          </div>
        ) : (
          <SubagentWords key={entry.step.step} step={entry.step} />
        ),
      )}
    </div>
  )
}

/** What the line of a single call shows after its name. */
function Summary({ step }: { step: StreamStep }) {
  if (step.toolName === "Agent") {
    const agent = agentCall(step.input)
    return (
      <>
        {agent.name !== null && `${agent.name} `}
        {agent.task !== null && (
          <span className="font-sans text-[0.8125rem]">{agent.task}</span>
        )}
      </>
    )
  }
  // The input of a call comes after its start. A bar holds the place of the
  // argument until then, so the line keeps its shape.
  if (step.input === null && step.status === "running") {
    return (
      <span
        aria-hidden
        data-slot="summary-placeholder"
        className="inline-block h-3 w-28 animate-pulse rounded-sm bg-muted align-middle motion-reduce:animate-none"
      />
    )
  }
  const argument =
    step.format === "terminal"
      ? commandLine(commandOf(step.input))
      : callArgument(step)
  // A result that is not a diff or a terminal, such as "Saved the note
  // trip.", shows on a wide line. The result of an Agent call starts with
  // the hand-back frame of `claude`, so it shows none.
  const result =
    stepState(step) === "output-available" &&
    step.format !== "terminal" &&
    step.format !== "diff"
      ? toolResultLine(step.output)
      : ""
  return (
    <>
      {argument}
      {result !== "" && (
        <span className="hidden font-sans @md/tr:inline">
          {argument !== "" && " · "}
          {result}
        </span>
      )}
    </>
  )
}

/** What the line says after the call: its count, note or result, then its time. */
function callMeta(
  group: CallGroup,
  state: ToolState,
  ms: number | null,
): React.ReactNode {
  const what = metaOf(group, state)
  // A call under 1s gets no time, so the quick calls stay quiet.
  const time = ms !== null && ms >= 1000 ? formatStepDuration(ms) : null
  if (time === null) return what
  if (what === null) return time
  return (
    <>
      {what} · {time}
    </>
  )
}

function metaOf(group: CallGroup, state: ToolState): React.ReactNode {
  const [only] = group.steps
  if (group.steps.length > 1) return `×${group.steps.length}`
  if (only === undefined) return null
  const note = NOTE[state]
  if (note !== undefined) return note
  if (only.toolName === "Agent") {
    return subagentCount(group, group.running > 0) || null
  }
  const diff = callDiff(only)
  if (diff !== null) return <DiffCounts view={diff.view} />
  if (inTerminal(only) && only.output !== null) {
    const { end } = callTerminal(only)
    // A live, stopped or unknown end has no note.
    if (end.kind === "running" || end.kind === "stopped") return null
    if (end.kind === "unknown") return null
    return <TerminalEndNote end={end} />
  }
  return null
}

/** The parts that are set, with " · " between them. */
function joined(parts: React.ReactNode[]): React.ReactNode {
  const set = parts.filter(
    (part) => part !== null && part !== undefined && part !== false,
  )
  return set.map((part, index) => (
    <React.Fragment key={index}>
      {index > 0 && " · "}
      {part}
    </React.Fragment>
  ))
}

/** What a single call opens to. */
function Detail({
  group,
  step,
  state,
  failureMessage,
}: {
  group: CallGroup
  step: StreamStep
  state: ToolState
  failureMessage: string | null
}) {
  const input = inputText(step)
  if (state === "output-denied") {
    const note = step.approval?.note
    return (
      <>
        {input && <IoBlock label="Input" value={input} />}
        {step.output !== null ? (
          <IoBlock label="Output" value={step.output} />
        ) : (
          // A dropped call gets no result. The model reads the denial when
          // it makes the call again.
          note && <IoBlock label="Your note" value={note} />
        )}
      </>
    )
  }
  if (state === "output-cancelled") {
    return input && <IoBlock label="Input" value={input} />
  }
  if (step.toolName === "Agent" && group.subagent.length > 0) {
    return (
      <>
        {showsError(step) && (
          <CallError failureMessage={failureMessage} output={step.output} />
        )}
        <SubagentRail entries={group.subagent} />
      </>
    )
  }
  if (state === "output-error") {
    return (
      <>
        <CallError failureMessage={failureMessage} output={step.output} />
        {input && <IoBlock label="Input" value={input} />}
      </>
    )
  }
  // Any tool can send output while it runs.
  if (state === "input-available" && !inTerminal(step)) {
    return step.liveOutput !== null ? (
      <IoBlock label="Output so far" value={step.liveOutput} />
    ) : (
      input && <IoBlock label="Input" value={input} />
    )
  }
  return <CallDetail step={step} />
}

/**
 * One call, or the calls of one tool in a turn, as a quiet line that opens
 * in place. A call stays closed while it runs and after it ends, so the
 * timeline does not grow and shrink under the reader. It opens only on a
 * click, or on the error of the call where the run failed. On a phone, a
 * call that the sheet holds opens there.
 */
export function ChatTool({
  group,
  failureMessage,
  icon = false,
  inSheet = false,
  title,
  summary,
  note,
  recovered = false,
  durationMs,
  after,
}: {
  group: CallGroup
  /** Why the run failed, when it failed at this call. */
  failureMessage: string | null
  /** Draw the icon in the line. The timeline draws it otherwise. */
  icon?: boolean
  /** The sheet of a phone holds the calls of the group (`sheetCalls`). */
  inSheet?: boolean
  /** In place of the tool name, as "Edit" for a command that edits a file. */
  title?: React.ReactNode
  /** In place of the argument of the call. */
  summary?: React.ReactNode
  /** Before the meta of the call, as "via sed". */
  note?: React.ReactNode
  /** The call failed and the run went on: grey, with no red pill. */
  recovered?: boolean
  /** In place of the time of the group, as a time from the step start. */
  durationMs?: number
  /** After the meta of the call, as a time bar or a live clock. */
  after?: React.ReactNode
}) {
  const [only] = group.steps
  const many = group.steps.length > 1
  const state = groupState(group)
  const phone = useIsPhone()
  const openSheet = useOpenCall()
  const [open, setOpen] = React.useState<boolean>()
  const auto = only !== undefined && !many && failureMessage !== null
  if (only === undefined) return null
  const sheet = inSheet && !many && phone
  const verb = many ? undefined : VERB[state]
  const pill = recovered
    ? undefined
    : many
      ? state === "output-error"
        ? `${group.errors} failed`
        : undefined
      : pillOf(only)
  const meta = callMeta(group, state, durationMs ?? group.durationMs)
  return (
    <Tool
      data-call={group.toolName}
      open={open ?? auto}
      onOpenChange={(next) => {
        // The sheet holds this call on a phone, with the calls around it.
        if (next && sheet) {
          openSheet(only.step)
          return
        }
        setOpen(next)
      }}
    >
      <ToolHeader
        state={state}
        icon={icon ? groupIcon(group) : null}
        title={
          <>
            {verb && `${verb} `}
            <span className="font-mono text-[0.8125rem]">
              {title ?? group.toolName}
            </span>
          </>
        }
        summary={
          summary ?? (many ? callSummary(group).text : <Summary step={only} />)
        }
        meta={
          note === undefined && !recovered && after === undefined ? (
            meta
          ) : (
            <span className="inline-flex items-center gap-1.5">
              {joined([
                note,
                meta,
                recovered && <span className="italic">recovered</span>,
              ])}
              {after}
            </span>
          )
        }
        pill={pill}
      />
      <ToolContent>
        {many ? (
          <div className="flex flex-col gap-0.5 pl-3">
            {group.each.map((one) => (
              <ChatTool
                key={one.id}
                group={one}
                failureMessage={null}
                icon
                inSheet={inSheet}
              />
            ))}
          </div>
        ) : (
          <Detail
            group={group}
            step={only}
            state={state}
            failureMessage={failureMessage}
          />
        )}
      </ToolContent>
    </Tool>
  )
}
