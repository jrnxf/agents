// The answer of the owner to an approval (spec 5.7, 5.14). The answer is
// stored with its event in one transaction. When it was the last pending
// answer of the run, the executor resumes the run one time. The executor
// builds that resume from the database, so an answer that comes while no
// executor runs takes effect at the next start.

import { answerApproval, type ApprovalRecord } from "../db/approvals"

import type { Db } from "../db/pool"
import type { RunRecord } from "../db/runs"
import type { Executor } from "../runs/executor"

export type ApprovalErrorReason = "not_found" | "already_answered" | "run_ended"

export class ApprovalError extends Error {
  readonly reason: ApprovalErrorReason

  constructor(reason: ApprovalErrorReason, message: string) {
    super(message)
    this.name = "ApprovalError"
    this.reason = reason
  }
}

export type ApprovalAnswer = {
  decision: "approve" | "deny"
  /** Goes to the model with the answer. */
  note?: string
}

export type Approvals = {
  /**
   * Stores the answer, and resumes the run after its last pending answer.
   * Throws ApprovalError for an unknown approval, an approval that has an
   * answer, and an approval of a run that ended.
   */
  answer(
    approvalId: string,
    answer: ApprovalAnswer,
  ): Promise<{ approval: ApprovalRecord; run: RunRecord }>
}

export function createApprovals(deps: {
  db: Db
  executor: Executor
}): Approvals {
  const { db, executor } = deps
  return {
    async answer(approvalId, answer) {
      const note = answer.note?.trim() ? answer.note.trim() : null
      const result = await answerApproval(db, approvalId, {
        state: answer.decision === "approve" ? "approved" : "denied",
        note,
      })
      switch (result.kind) {
        case "not_found":
          throw new ApprovalError(
            "not_found",
            `No approval with id "${approvalId}".`,
          )
        case "already_answered":
          throw new ApprovalError(
            "already_answered",
            `The approval is already ${result.approval.state.replace("_", " ")}.`,
          )
        case "run_ended":
          throw new ApprovalError(
            "run_ended",
            `The run already ended as ${result.run.state}.`,
          )
        // A pending approval of a run that is not waiting cannot be: the
        // run waits from the store of its approvals to their last answer.
        case "not_waiting":
          throw new ApprovalError(
            "already_answered",
            `The run is ${result.run.state} and takes no answer now.`,
          )
        case "answered":
          executor.announce(result.run, [result.event])
          if (result.pendingLeft === 0) executor.resume(result.run.id)
          return { approval: result.approval, run: result.run }
      }
    },
  }
}
