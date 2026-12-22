// What is open in a thread now, for a reader that joins in the middle of a
// step (thread protocol spec 5.4): the text of the block that the agent
// writes now, and the output so far of each tool call that runs now. A
// delta has no cursor and the store does not hold it, so the host keeps
// this in memory, from the frames that it shows to its readers. After a
// restart it is empty: the resumed turn writes its text again, and the
// result of a call holds its output. It follows `platform/runs/live-buffer.ts`
// of the service, which gives the same frame.
import type {
  OpenBlock,
  OpenState,
  OpenToolOutput,
} from "@jrnxf/agents/chat/protocol"

import type { HostFrame } from "./host"

/**
 * The most characters of output that one call keeps: the last ones. The
 * service keeps the same cap, and the client replaces its output with the
 * text of a snapshot.
 */
export const TOOL_OUTPUT_CHARS = 30_000

export type OpenTracker = {
  /** Takes each frame that the host shows to its readers, in order. */
  see(frame: HostFrame): void
  /** What is open now, or null when nothing is. Copies. */
  open(): OpenState | null
}

export function trackOpen(): OpenTracker {
  // Each with its turn: a stopped turn can write its `result` after the
  // next turn started, and the end of one turn must not clear the other.
  let block: (OpenBlock & { turn: string }) | null = null
  const outputs = new Map<number, OpenToolOutput & { turn: string }>()

  function endTurn(turn: string) {
    if (block?.turn === turn) block = null
    for (const [step, output] of outputs) {
      if (output.turn === turn) outputs.delete(step)
    }
  }

  return {
    see(frame) {
      if (frame.type === "gone") {
        block = null
        outputs.clear()
        return
      }
      if (frame.type === "entry") {
        const { event, turn } = frame.entry
        if (event.type === "result" || event.type === "run.cancel") {
          if (turn !== undefined) endTurn(turn)
          return
        }
        if (!("step" in event) || typeof event.step !== "number") return
        if (event.type === "step.start") {
          // A step of a subagent runs inside its Agent call, and the block
          // of the main loop goes on.
          if (
            "parentToolUseId" in event &&
            event.parentToolUseId !== undefined
          ) {
            return
          }
          block = null
        } else if (event.type === "step.end") {
          if (block?.step === event.step) block = null
          outputs.delete(event.step)
        }
        return
      }
      if (frame.type !== "delta") return
      const { delta, turn } = frame
      switch (delta.type) {
        case "text.delta":
        case "thinking.delta": {
          const kind = delta.type === "text.delta" ? "text" : "thinking"
          if (block?.step === delta.step && block.kind === kind) {
            block.text += delta.text
          } else {
            block = { turn, step: delta.step, kind, text: delta.text }
          }
          return
        }
        case "tool.output": {
          const open = outputs.get(delta.step)
          // A cut drops the output before it.
          const text = (delta.cut ? "" : (open?.text ?? "")) + delta.text
          const over = text.length > TOOL_OUTPUT_CHARS
          outputs.set(delta.step, {
            turn,
            step: delta.step,
            toolUseId: delta.toolUseId,
            text: over ? text.slice(-TOOL_OUTPUT_CHARS) : text,
            cut: over || delta.cut === true || (open?.cut ?? false),
          })
          return
        }
        // The `tool.input` entry holds the whole command, so no snapshot
        // holds it (as in the service).
        case "command.delta":
          return
      }
    },
    open() {
      if (block === null && outputs.size === 0) return null
      return {
        block:
          block === null
            ? null
            : { step: block.step, kind: block.kind, text: block.text },
        toolOutputs: [...outputs.values()]
          .toSorted((a, b) => a.step - b.step)
          .map(({ step, toolUseId, text, cut }) => ({
            step,
            toolUseId,
            text,
            cut,
          })),
      }
    },
  }
}
