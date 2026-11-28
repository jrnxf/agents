import * as React from "react"
import { useNavigate } from "@tanstack/react-router"
import type { RetryRunRequest } from "@platform/http/api-types"

import { useAnswerApproval, useRetryRun } from "@/api/queries"

export type Decision = "approve" | "deny"
export type RetryFrom = RetryRunRequest["from"]

/**
 * The answers and the retries of one run. A card at its step and the pinned
 * bar show the same control, so both read one state: a note typed at the
 * card goes with an answer from the bar, and a failed answer shows at both.
 */
export type RunControls = {
  /** The note that the owner typed for an open approval. */
  noteOf(approvalId: string): string
  setNote(approvalId: string, note: string): void
  /** Sends the answer with the typed note. One answer is on its way at a time. */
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
  children,
}: {
  runId: string
  children: React.ReactNode
}) {
  const navigate = useNavigate()
  const answer = useAnswerApproval(runId)
  const retry = useRetryRun(runId)
  const [notes, setNotes] = React.useState<Record<string, string>>({})

  const { mutate: sendAnswer, isPending: answerPending } = answer
  const { mutate: sendRetry, isPending: retryPending } = retry
  const controls: RunControls = {
    noteOf: (approvalId) => notes[approvalId] ?? "",
    setNote: (approvalId, note) =>
      setNotes((current) => ({ ...current, [approvalId]: note })),
    answer(approvalId, decision) {
      if (answerPending) return
      const note = (notes[approvalId] ?? "").trim()
      sendAnswer({ approvalId, decision, ...(note === "" ? {} : { note }) })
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
          onSuccess: ({ run }) =>
            void navigate({ to: "/runs/$runId", params: { runId: run.id } }),
        }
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
