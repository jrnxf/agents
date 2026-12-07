// What the service knows of a live run that the event log does not hold
// (spec 5.4): the text of the block that the model writes now, the output of
// the tool calls that run now (M4 6.4), and the step that runs now. Deltas
// are not stored, so a client that connects in the middle of a block or a
// call gets the text from here. The buffer is in memory. After a crash it is
// empty, the resumed turn writes the text again, and the result of the call
// holds its output.

import type { Executor } from "./executor"

export type OpenBlock = {
  step: number
  kind: "text" | "thinking"
  /** The text from the start of the block to now. */
  text: string
}

export type OpenToolOutput = {
  step: number
  toolUseId: string
  /** The output so far, at most the last toolOutputChars characters. */
  text: string
  /** True once the output went over the cap: the start of `text` is gone. */
  cut: boolean
}

/**
 * The cap of the output kept for one call. The built-in Bash tool cuts the
 * output that the model gets at the same size (M4 2.2, F14).
 */
export const toolOutputChars = 30_000

export type LiveBuffer = {
  /** The block that is open now, or null. A copy: the caller may keep it. */
  block(runId: string): OpenBlock | null
  /** The step that started last and has not ended, or null. */
  step(runId: string): number | null
  /** The output so far of each call that runs now, in step order. Copies. */
  toolOutputs(runId: string): OpenToolOutput[]
  /** Stops listening and forgets all runs. */
  close(): void
}

export function createLiveBuffer(
  executor: Pick<Executor, "subscribeAll">,
): LiveBuffer {
  const blocks = new Map<string, OpenBlock>()
  const steps = new Map<string, number>()
  // By run, then by step.
  const outputs = new Map<string, Map<number, OpenToolOutput>>()

  const stop = executor.subscribeAll((notice) => {
    if (notice.type === "state") {
      // A state change ends the process of the run or starts a new one. A
      // block or a step from before it cannot continue.
      blocks.delete(notice.run.id)
      steps.delete(notice.run.id)
      outputs.delete(notice.run.id)
      return
    }
    // The budget notices are for the owner, not for the live view.
    if (notice.type !== "event") return
    const { runId, event } = notice
    switch (event.type) {
      case "step.start":
        // A step of a subagent runs inside its Agent call. It is not the
        // step of the main loop, and the open block goes on.
        if (event.parentToolUseId !== undefined) break
        steps.set(runId, event.step)
        blocks.delete(runId)
        break
      case "step.end":
        if (steps.get(runId) === event.step) steps.delete(runId)
        if (blocks.get(runId)?.step === event.step) blocks.delete(runId)
        outputs.get(runId)?.delete(event.step)
        if (outputs.get(runId)?.size === 0) outputs.delete(runId)
        break
      case "tool.output": {
        let calls = outputs.get(runId)
        if (calls === undefined) {
          calls = new Map()
          outputs.set(runId, calls)
        }
        const open = calls.get(event.step)
        // A cut drops the output before it: the follower skipped ahead.
        const text = (event.cut ? "" : (open?.text ?? "")) + event.text
        const over = text.length > toolOutputChars
        calls.set(event.step, {
          step: event.step,
          toolUseId: event.toolUseId,
          text: over ? text.slice(-toolOutputChars) : text,
          cut: over || event.cut === true || (open?.cut ?? false),
        })
        break
      }
      case "text.delta":
      case "thinking.delta": {
        const kind = event.type === "text.delta" ? "text" : "thinking"
        const open = blocks.get(runId)
        if (open?.step === event.step && open.kind === kind) {
          open.text += event.text
        } else {
          blocks.set(runId, { step: event.step, kind, text: event.text })
        }
        break
      }
      default:
        break
    }
  })

  return {
    block(runId) {
      const open = blocks.get(runId)
      return open ? { ...open } : null
    },
    step: (runId) => steps.get(runId) ?? null,
    toolOutputs(runId) {
      const calls = [...(outputs.get(runId)?.values() ?? [])]
      return calls
        .toSorted((a, b) => a.step - b.step)
        .map((call) => ({ ...call }))
    },
    close() {
      stop()
      blocks.clear()
      steps.clear()
      outputs.clear()
    },
  }
}
