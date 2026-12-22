import {
  replyOf,
  RESULT_TOOL,
  writesUnseen,
  type RunView as RunStream,
  type StreamStep,
  type Turn,
} from "@jrnxf/agents/chat/client"
import * as React from "react"

import { rowEnded } from "@/api/transcript"
import { idleSince } from "@/components/ai/thinking"

import type { ApiRun, ApiRunState } from "@platform/http/api-types"

/**
 * How long the page holds the end of a run for the run row. The service
 * writes the row before it sends the end frame, so one read gets it: 17ms in
 * a replay of a real run. The first read again comes after 1s (`useRowEnd`),
 * so a hold past that waits for a read that already failed. 1s is also the
 * limit under which a wait does not break the flow of a person (Nielsen,
 * "Usability Engineering", 1993).
 */
export const ROW_WAIT_MS = 1000

/**
 * The stream of a run, with its success held until the run row ends, for
 * `ROW_WAIT_MS` at most. Only the row holds the result sentence and the
 * pull request, so the reply, its card and "Worked for" then show in one
 * draw. The held stream is the one of the moment before the end frame: the
 * run stopped work at `endedAt`, so its clocks stand still. A failure
 * already waits for the row (`runStateOf`).
 */
export function useRowHold(run: ApiRun, view: RunStream): RunStream {
  const waits = view.ended && view.state === "succeeded" && !rowEnded(run.state)
  // The run whose wait is over, so a new run of the page waits again.
  const [over, setOver] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (!waits) return
    const timer = setTimeout(() => setOver(run.id), ROW_WAIT_MS)
    return () => clearTimeout(timer)
  }, [waits, run.id])
  if (!waits || over === run.id) return view
  return { ...view, state: "running", ended: false }
}

/** A step that says something: not a text step that ended with no text. */
function said(step: StreamStep): boolean {
  return step.kind !== "text" || step.status === "running" || step.text !== ""
}

/**
 * Whether the model works on its next step of a live run, and since when.
 * A Bash call whose command has no text to show yet still counts as
 * thinking. With no reply text, so does the call that gives the result, up
 * to the end (`useRowHold`): the result sentence of the row is the reply
 * then. Once the result call ran, a reply text ends the thinking, so
 * "Thinking" never shows beside a finished reply. Nor does a wait right
 * after a reply text: the next step starts 3ms to 14ms after a text in a
 * replay of a real run, and a real thought comes as its own thinking step.
 * That step is thinking while it streams. Else a thought that joins the
 * turn of the reply left the reply in place, and "Thinking" showed only in
 * the 137ms between the end of the thought and the next text, in a replay of
 * a Codex run.
 *
 * A text step that ended with no text says nothing, so it is not the newest
 * step and has no turn here. A Codex run ends with one such step, whose
 * usage makes it a turn of its own: "Thinking" showed for 17ms to 83ms
 * before the end, beside the reply.
 *
 * The thought of the run starts when its work stops. A thinking step keeps
 * that time, so the count does not start again when the step opens. Nor
 * does a call whose command has no text yet.
 */
export function liveThinking(input: {
  view: RunStream
  turns: readonly Turn[]
  state: ApiRunState
}): { thinking: boolean; thinkingSince: number | null } {
  const { view, turns, state } = input
  const working = state === "running" && !view.ended
  if (!working) return { thinking: false, thinkingSince: null }
  const replied =
    replyOf(
      turns
        .filter((turn) => turn.steps.some(said))
        .map((turn) => ({ turn, failedStep: null })),
      false,
    ).reply !== null
  const open = view.steps.find((s) => s.step === view.openStep)
  const writing =
    open !== undefined &&
    (writesUnseen(open) || (open.toolName === RESULT_TOOL && !replied))
      ? open
      : undefined
  const thought = open?.kind === "thinking"
  const resulted = view.steps.some(
    (s) => s.toolName === RESULT_TOOL && s.status === "done" && !s.isError,
  )
  const newest = view.steps.findLast(
    (s) => s.parentToolUseId === null && said(s),
  )
  const afterReply = replied && newest?.kind === "text"
  return {
    thinking:
      view.openStep === null
        ? !afterReply && !(resulted && replied)
        : writing !== undefined || thought,
    thinkingSince: idleSince({
      ...view,
      steps: view.steps.filter((s) => s !== writing),
    }),
  }
}
