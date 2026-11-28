// What the service knows of a live run that the event log does not hold
// (spec 5.4): the text of the block that the model writes now, and the step
// that runs now. Text and thinking deltas are not stored, so a client that
// connects in the middle of a block gets the text from here. The buffer is in
// memory. After a crash it is empty, and the resumed turn writes the text
// again.

import type { Executor } from "./executor"

export type OpenBlock = {
  step: number
  kind: "text" | "thinking"
  /** The text from the start of the block to now. */
  text: string
}

export type LiveBuffer = {
  /** The block that is open now, or null. A copy: the caller may keep it. */
  block(runId: string): OpenBlock | null
  /** The step that started last and has not ended, or null. */
  step(runId: string): number | null
  /** Stops listening and forgets all runs. */
  close(): void
}

export function createLiveBuffer(
  executor: Pick<Executor, "subscribeAll">
): LiveBuffer {
  const blocks = new Map<string, OpenBlock>()
  const steps = new Map<string, number>()

  const stop = executor.subscribeAll((notice) => {
    if (notice.type === "state") {
      // A state change ends the process of the run or starts a new one. A
      // block or a step from before it cannot continue.
      blocks.delete(notice.run.id)
      steps.delete(notice.run.id)
      return
    }
    // The budget notices are for the owner, not for the live view.
    if (notice.type !== "event") return
    const { runId, event } = notice
    switch (event.type) {
      case "step.start":
        steps.set(runId, event.step)
        blocks.delete(runId)
        break
      case "step.end":
        if (steps.get(runId) === event.step) steps.delete(runId)
        if (blocks.get(runId)?.step === event.step) blocks.delete(runId)
        break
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
    close() {
      stop()
      blocks.clear()
      steps.clear()
    },
  }
}
