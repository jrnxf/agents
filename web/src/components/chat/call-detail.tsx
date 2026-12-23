import {
  bashView,
  builtinDiff,
  diffView,
  formatStepDuration,
  isBuiltinStep,
  terminalView,
  type DiffView,
  type StreamStep,
} from "@jrnxf/agents/chat/client"

import { DiffBlock } from "./diff-block"
import { IoBlock, inputText, showsError } from "./steps"
import { TerminalBlock } from "./terminal-block"

import type * as React from "react"

/** The time of a call. A call of a few milliseconds must not read as no time. */
export function callDuration(ms: number | null): string {
  if (ms === null) return ""
  return ms < 50 ? "<0.1s" : formatStepDuration(ms)
}

/**
 * The diff of a call with the diff format: from its result, or from the
 * input of an Edit or Write of `claude`. A failed Edit or Write changed
 * nothing, so it has no diff and shows its error.
 */
export function callDiff(
  step: StreamStep,
): { view: DiffView; text: string | null } | null {
  if (step.format !== "diff") return null
  if (isBuiltinStep(step)) return showsError(step) ? null : builtinDiff(step)
  const view = diffView(step)
  return view === null ? null : { view, text: step.output }
}

/** The terminal of a call with the terminal format, as `claude` or a tool wrote it. */
export function callTerminal(step: StreamStep) {
  return isBuiltinStep(step) ? bashView(step) : terminalView(step)
}

/**
 * True when the call shows in its terminal block: live, then with its
 * result, and with what came when the run ended before it. A failed call
 * and a dropped call have no command result, so they show as any tool.
 */
export function inTerminal(step: StreamStep): boolean {
  return (
    step.format === "terminal" &&
    !showsError(step) &&
    (step.output !== null ||
      step.status === "running" ||
      step.status === "stopped")
  )
}

/**
 * What the call sent and got: its diff, its terminal or its input and output.
 * `afterInput` and `afterOutput` show under the part they name. A diff or a
 * terminal shows both parts in one block, so both go under it.
 */
export function CallDetail({
  step,
  afterInput,
  afterOutput,
}: {
  step: StreamStep
  afterInput?: React.ReactNode
  afterOutput?: React.ReactNode
}) {
  const diff = inTerminal(step) ? null : callDiff(step)
  if (inTerminal(step) || (diff !== null && diff.text !== null)) {
    return (
      <div className="flex flex-col gap-1">
        {diff !== null && diff.text !== null ? (
          <DiffBlock view={diff.view} text={diff.text} />
        ) : (
          <TerminalBlock
            view={callTerminal(step)}
            startedAt={step.callStartedAt}
            limitSec={step.limitSec}
          />
        )}
        {afterInput}
        {afterOutput}
      </div>
    )
  }
  const input = inputText(step)
  return (
    <div className="flex flex-col gap-2">
      {input && (
        <div className="flex flex-col gap-1">
          <IoBlock label="Input" value={input} />
          {afterInput}
        </div>
      )}
      {!input && afterInput}
      {step.output !== null && (
        <div className="flex flex-col gap-1">
          <IoBlock
            label="Output"
            value={step.output}
            destructive={showsError(step)}
          />
          {afterOutput}
        </div>
      )}
      {step.output === null && afterOutput}
    </div>
  )
}
