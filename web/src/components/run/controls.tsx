import { useNavigate } from "@tanstack/react-router"
import * as React from "react"

import {
  approvalNote,
  nextBaseline,
  pendingApprovalKey,
  type NoteBaseline,
} from "@/api/approval-note"
import { useAnswerApproval, useRetryRun } from "@/api/queries"

import type { StreamStep } from "@jrnxf/agents/chat/client"
import type { RetryRunRequest } from "@platform/http/api-types"

export type Decision = "approve" | "deny"
export type RetryFrom = RetryRunRequest["from"]

/**
 * The answers and the retries of one run. A card at its step and the pinned
 * bar show the same control, so both read one state: a failed answer shows
 * at both. The note of an answer is the text that the owner typed in the
 * composer while the approval waited, so a note typed there goes with an
 * answer from the card or from the bar. A draft from before the approval
 * is a steer, and an answer leaves it in the field.
 */
export type RunControls = {
  /** The text of the composer. While an approval waits, it is the note. */
  draft: string
  setDraft(text: string): void
  /** Sends the answer, with the draft as its note if it changed while the approval waited. One answer is on its way at a time. */
  answer(approvalId: string, decision: Decision): void
  answering: { approvalId: string; decision: Decision } | null
  /** Why the last answer did not count, for example a 409: an answer came first. */
  answerError: { approvalId: string; message: string } | null
  /** Starts a retry of the failed run, then opens the new run. */
  retry(from: RetryFrom): void
  retrying: RetryFrom | null
  retryError: string | null
}

const RunControlsContext = React.createContext<RunControls | null>(null)

export function RunControlsProvider({
  runId,
  steps,
  children,
}: {
  runId: string
  /** The steps of the run, to see when an approval begins to wait. */
  steps: readonly StreamStep[]
  children: React.ReactNode
}) {
  const navigate = useNavigate()
  const answer = useAnswerApproval(runId)
  const retry = useRetryRun(runId)
  const [draft, setDraft] = React.useState("")
  // The draft at the time that the pending approval began. A new approval
  // takes the draft of that render.
  const [baseline, setBaseline] = React.useState<NoteBaseline>({
    key: null,
    draft: "",
  })
  const next = nextBaseline(baseline, pendingApprovalKey(steps), draft)
  if (next !== baseline) setBaseline(next)

  const { mutate: sendAnswer, isPending: answerPending } = answer
  const { mutate: sendRetry, isPending: retryPending } = retry
  const controls: RunControls = {
    draft,
    setDraft,
    answer(approvalId, decision) {
      if (answerPending) return
      const note = approvalNote(draft, next)
      sendAnswer(
        { approvalId, decision, ...(note === null ? {} : { note }) },
        // The composer keeps its text when the answer fails, and when the
        // text was not a note.
        { onSuccess: () => note !== null && setDraft("") },
      )
    },
    answering:
      answer.isPending && answer.variables !== undefined
        ? {
            approvalId: answer.variables.approvalId,
            decision: answer.variables.decision,
          }
        : null,
    answerError:
      answer.isError && answer.variables !== undefined
        ? {
            approvalId: answer.variables.approvalId,
            message: answer.error.message,
          }
        : null,
    retry(from) {
      if (retryPending) return
      sendRetry(
        { from },
        {
          // The retry is in the same thread, so the link stays the same.
          onSuccess: ({ run }) =>
            void navigate({
              to: "/threads/$threadId",
              params: { threadId: run.chain },
            }),
        },
      )
    },
    retrying: retry.isPending ? (retry.variables?.from ?? null) : null,
    retryError: retry.isError ? retry.error.message : null,
  }
  return (
    <RunControlsContext.Provider value={controls}>
      {children}
    </RunControlsContext.Provider>
  )
}

export function useRunControls(): RunControls {
  const controls = React.useContext(RunControlsContext)
  if (controls === null) {
    throw new Error("useRunControls needs a RunControlsProvider.")
  }
  return controls
}
