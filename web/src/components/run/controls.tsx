import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useMatchRoute, useNavigate, useRouter } from "@tanstack/react-router"
import * as React from "react"

import { OWNER_QUESTION_CARD } from "./owner-question-card"
import { PULL_REQUEST_CARD } from "./pull-request-card"
import {
  approvalNote,
  nextBaseline,
  pendingApprovalKey,
  type NoteBaseline,
} from "@/api/approval-note"
import {
  runQuery,
  useAnswerApproval,
  useFollowUp,
  useRetryRun,
  type SentMessage,
} from "@/api/queries"
import { warmChatSession } from "@/api/sse"
import {
  ApprovalControlsContext,
  type ApprovalDecision,
  type HostApprovalCard,
} from "@/components/chat/approval-card"

import type { StreamStep } from "@jrnxf/agents/chat/client"
import type {
  ApiRun,
  FollowUpRequest,
  RetryRunRequest,
} from "@platform/http/api-types"

export type Decision = ApprovalDecision

/**
 * A follow-up from Send until the new run swaps in, or one that failed. The
 * transcript shows it at once, where the new run will show it.
 */
export type OutgoingFollowUp = {
  message: SentMessage<FollowUpRequest>
  /** The new run, once the service made it. */
  run: ApiRun | null
  /** When the owner sent it, in ms. */
  sentAt: number
  /** Why the send failed. Null while it is on its way. */
  error: Error | null
}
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
  /**
   * Sends the answer, with the draft as its note if it changed while the
   * approval waited. A given note goes instead, null sends no note, and with
   * either the draft stays. One answer is on its way at a time.
   */
  answer(approvalId: string, decision: Decision, note?: string | null): void
  answering: { approvalId: string; decision: Decision } | null
  /** Why the last answer did not count, for example a 409: an answer came first. */
  answerError: { approvalId: string; message: string } | null
  /** Starts a retry of the failed run, then opens the new run. */
  retry(from: RetryFrom): void
  retrying: RetryFrom | null
  retryError: string | null
  /**
   * Sends a follow-up, then opens the new run. `edit` puts the message back
   * in the composer, when the owner edits a failed send.
   */
  followUp(message: SentMessage<FollowUpRequest>, edit: () => void): void
  /** True from Send until the new run swaps in, or until the send fails. */
  followingUp: boolean
  /**
   * The newest follow-up while it is on its way, after it failed, or when
   * the service made its run but the page did not swap to it.
   */
  outgoing: OutgoingFollowUp | null
  /** Sends the failed follow-up again. */
  sendAgain(): void
  /** Puts the failed follow-up back in the composer. */
  editFailed(): void
}

const RunControlsContext = React.createContext<RunControls | null>(null)

export function RunControlsProvider({
  runId,
  chain,
  steps,
  children,
}: {
  runId: string
  /** The thread of the run: the id of its first run. */
  chain: string
  /** The steps of the run, to see when an approval begins to wait. */
  steps: readonly StreamStep[]
  children: React.ReactNode
}) {
  const navigate = useNavigate()
  const router = useRouter()
  const matchRoute = useMatchRoute()
  const client = useQueryClient()
  const answer = useAnswerApproval(runId)
  const retry = useRetryRun(runId)
  const followUp = useFollowUp(runId)
  // The composer that sent the follow-up puts the message back on an edit.
  const edit = React.useRef<() => void>(() => undefined)
  // A sent follow-up shows until the page swaps to the new run. The swap
  // needs the row of the thread to list the new run. When the row loads
  // again without it, the swap does not come, and the follow-up stops.
  const [leaving, setLeaving] = React.useState<{
    runId: string
    at: number
  } | null>(null)
  const thread = useQuery({
    ...runQuery(chain),
    enabled: leaving !== null,
  })
  const swapping =
    leaving !== null &&
    (Math.max(thread.dataUpdatedAt, thread.errorUpdatedAt) <= leaving.at ||
      thread.data?.chain.some((r) => r.id === leaving.runId) === true)
  const followingUp = followUp.isPending || swapping

  const { mutate: sendFollowUp } = followUp
  const send = (message: SentMessage<FollowUpRequest>) =>
    sendFollowUp(message, {
      onSuccess: ({ run: next }) => {
        setLeaving({ runId: next.id, at: Date.now() })
        // The page of a run follows its thread to the new run in place, and
        // then moves its link (RunLinkPage). A move now would wait for the
        // route loader, which shows the skeleton.
        if (matchRoute({ to: "/runs/$runId" }) !== false) {
          // The row of this run names the new tip, and the page follows it.
          // A row that fails to load or still names this run would leave
          // the page here, so the route moves instead.
          void client
            .fetchQuery({ ...runQuery(runId), staleTime: 0 })
            .then((row) => row.tip ?? row.chain.at(-1)?.id)
            .catch(() => undefined)
            .then((tip) => {
              if (tip === next.id) return
              void navigate({ to: "/runs/$runId", params: { runId: next.id } })
            })
          return
        }
        void navigate({
          to: "/threads/$threadId",
          params: { threadId: next.chain },
        })
      },
    })
  const failed = followUp.isError ? followUp.variables : undefined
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
  // A retry from the start waits for the stream of its new thread before the
  // page moves, and its button stays busy until then.
  const [opening, setOpening] = React.useState<RetryFrom | null>(null)
  const controls: RunControls = {
    draft,
    setDraft,
    answer(approvalId, decision, given) {
      if (answerPending) return
      const fromDraft = given === undefined ? approvalNote(draft, next) : null
      const note = given === undefined ? fromDraft : given
      sendAnswer(
        { approvalId, decision, ...(note === null ? {} : { note }) },
        // The composer keeps its text when the answer fails, and when the
        // text was not a note.
        { onSuccess: () => fromDraft !== null && setDraft("") },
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
    retry(retryFrom) {
      if (retryPending || opening !== null) return
      sendRetry(
        { from: retryFrom },
        {
          // A retry from a step is in the same thread, and its page shares
          // the stream of the thread with this page. A retry from the start
          // is a new thread: its stream opens here, so its page shows the run
          // in its first frame and not the skeleton.
          onSuccess: async ({ run }) => {
            if (run.chain !== chain) {
              const from = router.state.location.pathname
              setOpening(retryFrom)
              await client.ensureQueryData(runQuery(run.chain)).catch(() => {})
              await warmChatSession(client, run.chain, run.id)
              // The owner went to another page in the meantime, which wins.
              // A new hash or search on this page does not count.
              if (router.state.location.pathname !== from) {
                setOpening(null)
                return
              }
            }
            // The button stays busy until the page moves, so a second click
            // cannot start a second thread.
            await navigate({
              to: "/threads/$threadId",
              params: { threadId: run.chain },
            }).finally(() => setOpening(null))
          },
        },
      )
    },
    retrying: retry.isPending ? (retry.variables?.from ?? null) : opening,
    retryError: retry.isError ? retry.error.message : null,
    followUp(message, onEdit) {
      if (followingUp || failed !== undefined) return
      edit.current = onEdit
      send(message)
    },
    followingUp,
    // TanStack keeps the variables of the newest send, so the transcript
    // shows the message from them (an optimistic update through the UI).
    // A sent message stays after a swap that did not come, as the service
    // has it.
    outgoing:
      followUp.variables !== undefined && !followUp.isIdle
        ? {
            message: followUp.variables,
            run: followUp.data?.run ?? null,
            sentAt: followUp.submittedAt,
            error: followUp.error,
          }
        : null,
    sendAgain() {
      if (failed !== undefined) send(failed)
    },
    editFailed() {
      if (failed === undefined) return
      edit.current()
      followUp.reset()
    },
  }
  return (
    <RunControlsContext.Provider value={controls}>
      <ApprovalControlsContext
        value={{
          answer: controls.answer,
          answering: controls.answering,
          answerError: controls.answerError,
          card: HOST_CARDS,
        }}
      >
        {children}
      </ApprovalControlsContext>
    </RunControlsContext.Provider>
  )
}

// The cards of the host: a pull request, and a question of the agent.
const HOST_CARDS: HostApprovalCard = {
  shows: (approval) =>
    PULL_REQUEST_CARD.shows(approval) || OWNER_QUESTION_CARD.shows(approval),
  Card(props) {
    const host = PULL_REQUEST_CARD.shows(props.approval)
      ? PULL_REQUEST_CARD
      : OWNER_QUESTION_CARD
    return <host.Card {...props} />
  },
  answeredLabel: (approval) =>
    OWNER_QUESTION_CARD.shows(approval)
      ? (OWNER_QUESTION_CARD.answeredLabel?.(approval) ?? null)
      : null,
}

export function useRunControls(): RunControls {
  const controls = React.useContext(RunControlsContext)
  if (controls === null) {
    throw new Error("useRunControls needs a RunControlsProvider.")
  }
  return controls
}
