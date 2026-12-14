import {
  approvalCards,
  effectLines,
  formatDuration,
  type ApprovalCardState,
  type RunView as RunStream,
  type StepApproval,
} from "@jrnxf/agents/chat/client"
import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ChevronLeftIcon, ChevronRightIcon, FileDiffIcon } from "lucide-react"
import * as React from "react"

import { ApiRequestError } from "@/api/client"
import { useAgents, useAnswerApproval, useRun } from "@/api/queries"
import { runChanged } from "@/api/run-changed"
import { useRunStream } from "@/api/sse"
import {
  formatAmount,
  liveTotals,
  runStateOf,
  workedMs,
} from "@/api/transcript"
import { runStatusOf } from "@/api/view"
import { ApprovalBody } from "@/components/chat/approval-card"
import { ChangesReviewDialog } from "@/components/review/changes-review"
import { Counts } from "@/components/review/parts"
import { ReviewProvider } from "@/components/review/review-state"
import { RunView } from "@/components/run/run-view"
import { StatusBadge } from "@/components/run/status"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

import type { ApiRun, ApiRunState } from "@platform/http/api-types"

type Decision = "approve" | "deny"

/** An approval that the service stored, so it has an id to answer. */
type StoredApproval = StepApproval & { id: string }

const NO_CARDS: ReadonlyMap<number, ApprovalCardState> = new Map()
const ENDED: ApiRunState[] = ["succeeded", "failed", "cancelled"]

// One column for the phone. A wider window keeps the column in its centre.
const column = "mx-auto w-full max-w-md"

function Screen({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-screen="approve"
      className="flex h-dvh min-w-0 flex-col bg-background text-sm"
    >
      {children}
    </div>
  )
}

function TopBar() {
  return (
    <header className="shrink-0 border-b">
      <div
        className={cn(
          column,
          "grid h-11 grid-cols-[1fr_auto_1fr] items-center px-2",
        )}
      >
        <Link
          to="/"
          className="inline-flex items-center gap-0.5 justify-self-start rounded-md px-1.5 py-1 text-[0.9375rem] text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ChevronLeftIcon aria-hidden className="size-5" />
          Home
        </Link>
        <span className="text-[0.9375rem] font-semibold">Approval</span>
        <span />
      </div>
    </header>
  )
}

/** The part between the top bar and the dock. It scrolls. */
function Content({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className={cn(column, "px-5 pt-4 pb-5")}>{children}</div>
    </main>
  )
}

function PhoneLabel({
  id,
  children,
}: {
  id?: string
  children: React.ReactNode
}) {
  return (
    <h2
      id={id}
      className="mt-5 mb-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"
    >
      {children}
    </h2>
  )
}

const title = "text-xl leading-7 font-semibold tracking-tight wrap-break-word"
const mono = "font-mono text-[0.8125rem] text-foreground"

/** A screen with one message: the run loads, or it was not found. */
function Notice({
  heading,
  children,
}: {
  heading: string
  children?: React.ReactNode
}) {
  return (
    <Screen>
      <TopBar />
      <Content>
        <h1 className={title}>{heading}</h1>
        {children}
      </Content>
    </Screen>
  )
}

/** The shape of the approval card and its dock, while the run loads. */
function Loading() {
  return (
    <Screen>
      <TopBar />
      <Content>
        <div aria-busy data-slot="approval-skeleton">
          <span role="status" className="sr-only">
            Loading the approval.
          </span>
          <Skeleton className="h-6 w-40 rounded-full" />
          <Skeleton className="mt-4 h-5.5 w-4/5" />
          <Skeleton className="mt-3 h-4 w-3/5" />
          <Skeleton className="mt-7 mb-3 h-3 w-28" />
          <div className="grid gap-2.5">
            <Skeleton className="h-4 w-11/12" />
            <Skeleton className="h-4 w-2/3" />
          </div>
          <Skeleton className="mt-7 mb-3 h-3 w-20" />
          <Skeleton className="h-28 w-full rounded-2xl" />
        </div>
      </Content>
      <div aria-hidden className="shrink-0 border-t bg-subtle">
        <div
          className={cn(
            column,
            "px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]",
          )}
        >
          <Skeleton className="h-11 rounded-xl" />
          <div className="mt-2.5 grid grid-cols-2 gap-2.5">
            <Skeleton className="h-12 rounded-xl" />
            <Skeleton className="h-12 rounded-xl" />
          </div>
          <div className="mt-2.5 flex h-5 justify-center">
            <Skeleton className="h-3 w-40 self-center" />
          </div>
        </div>
      </div>
    </Screen>
  )
}

/** The run has no call that waits for an answer of the owner. */
function NothingWaits({
  run,
  stream,
  error,
}: {
  run: ApiRun
  stream: RunStream
  /** Why the answer of this screen did not count. */
  error: string | null
}) {
  const state = runStateOf(run, stream)
  return (
    <Screen>
      <TopBar />
      <Content>
        {error !== null && (
          <p
            role="alert"
            className="mb-4 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-[0.9375rem] leading-6 text-destructive"
          >
            {error}
          </p>
        )}
        <StatusBadge status={runStatusOf(state)}>
          {state === "queued" ? "Queued" : undefined}
        </StatusBadge>
        <h1 className={cn(title, "mt-3")}>Nothing waits for you</h1>
        <p className="mt-1.5 text-sm leading-5 text-muted-foreground">
          <span className={mono}>{run.agentId}</span> run #{run.number} has no
          open approval.
        </p>
        <Link
          to="/runs/$runId"
          params={{ runId: run.id }}
          className={cn(
            buttonVariants({ variant: "outline" }),
            "mt-5 h-12 w-full rounded-xl text-base",
          )}
        >
          Open the run
        </Link>
      </Content>
    </Screen>
  )
}

/** The line under the buttons: what the run did before it asked. */
function waitLine(run: ApiRun, stream: RunStream): string {
  // The time the run worked, waits for the owner left out, as the head line
  // of the run page counts it. A subagent works inside its Agent call.
  // The times of the stream are times of the service.
  const active = workedMs(run, stream, Date.now() + stream.clockOffsetMs) ?? 0
  const cost = liveTotals(run, stream).costUsd
  const parts = [
    // Less than a second of work reads as "0s", so it has no part.
    active >= 1000 ? `${formatDuration(active / 1000)} active` : null,
    cost > 0
      ? // The cost of a run on the plan is an estimate at API prices.
        `${formatAmount(cost)} ${run.pool === "api" ? "so far" : "at API prices"}`
      : null,
  ].filter((part) => part !== null)
  const waits = "The run waits until you answer."
  return parts.length === 0 ? waits : `${waits} ${parts.join(", ")}.`
}

function Ask({
  run,
  stream,
  approval,
  position,
  total,
  busy,
  error,
  onAnswer,
}: {
  run: ApiRun
  stream: RunStream
  approval: StoredApproval
  /** The place of this call among the calls that wait: 1 for the first. */
  position: number
  total: number
  /** The decision that is on its way, or null. */
  busy: Decision | null
  /** Why the last answer did not count. */
  error: string | null
  onAnswer: (decision: Decision, note: string) => void
}) {
  const [note, setNote] = React.useState("")
  // The review of the changed files opens in a dialog, and the marks and the
  // scroll spot stay when the owner goes back to the call.
  const [reviewing, setReviewing] = React.useState(false)
  const effectId = React.useId()
  const effect = effectLines(approval.effect)
  const hasFacts = approval.fields.length > 0 || Boolean(approval.body)
  const { changes } = approval
  return (
    <Screen>
      {changes !== null && (
        <ChangesReviewDialog
          open={reviewing}
          approvalId={approval.id}
          summary={changes}
          answer={{
            busy: busy !== null,
            // The dialog closes, so the call screen shows the answer, or
            // why it did not count.
            onAnswer: (decision) => {
              setReviewing(false)
              onAnswer(decision, note)
            },
          }}
          onClose={() => setReviewing(false)}
        />
      )}
      <TopBar />
      <Content>
        <StatusBadge status="waiting">
          {total > 1
            ? `Waiting for approval, ${position} of ${total}`
            : "Waiting for approval"}
        </StatusBadge>
        <h1 className={cn(title, "mt-3")}>
          {approval.question ?? "Allow this call?"}
        </h1>
        <p className="mt-1.5 text-sm leading-5 wrap-break-word text-muted-foreground">
          <span className={mono}>{run.agentId}</span> run #{run.number} wants to
          call <span className={mono}>{approval.toolName}</span>
        </p>

        {effect.length > 0 && (
          <>
            <PhoneLabel id={effectId}>What it will do</PhoneLabel>
            <ul
              aria-labelledby={effectId}
              className="grid gap-1.5 text-[0.9375rem] leading-6"
            >
              {effect.map((line, index) => (
                <li key={index} className="flex gap-2.5">
                  <span
                    aria-hidden
                    className="mt-[0.6rem] size-1.5 shrink-0 rounded-full bg-foreground/50"
                  />
                  <span className="min-w-0 wrap-break-word">{line}</span>
                </li>
              ))}
            </ul>
          </>
        )}

        {approval.reason && (
          <>
            <PhoneLabel>Why the agent asks</PhoneLabel>
            <p className="text-[0.9375rem] leading-6 wrap-break-word text-muted-foreground">
              "{approval.reason}"
            </p>
          </>
        )}

        {hasFacts && (
          <>
            <PhoneLabel>The call</PhoneLabel>
            <dl className="grid gap-3 rounded-2xl border bg-card p-4 text-[0.9375rem] leading-6">
              {approval.fields.map((field) => (
                <div key={field.label} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {field.label}
                  </dt>
                  <dd className="font-medium wrap-break-word whitespace-pre-wrap">
                    {field.value}
                  </dd>
                </div>
              ))}
              {approval.body && (
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">Body</dt>
                  <dd>
                    <ApprovalBody
                      text={approval.body}
                      toggleClassName="text-sm"
                    />
                  </dd>
                </div>
              )}
            </dl>
          </>
        )}

        {changes !== null && changes.files > 0 && (
          <Button
            variant="outline"
            size="touch"
            className="mt-3 w-full justify-start"
            onClick={() => setReviewing(true)}
          >
            <FileDiffIcon />
            Review {changes.files} {changes.files === 1 ? "file" : "files"}
            <Counts
              added={changes.added}
              removed={changes.removed}
              className="text-xs"
            />
            <ChevronRightIcon className="ml-auto text-muted-foreground" />
          </Button>
        )}
      </Content>
      <div data-slot="phone-dock" className="shrink-0 border-t bg-subtle">
        <div
          className={cn(
            column,
            "px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]",
          )}
        >
          {error !== null && (
            <p
              role="alert"
              className="mb-2.5 text-[0.8125rem] leading-5 text-destructive"
            >
              {error}
            </p>
          )}
          <Input
            aria-label="Note for the agent"
            placeholder="Add a note for the agent (optional)"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            disabled={busy !== null}
            // 16 px, so the phone does not zoom in at a tap on the field.
            className="h-11 rounded-xl bg-background text-base md:text-base"
          />
          <div className="mt-2.5 grid grid-cols-2 gap-2.5">
            <Button
              variant="outline"
              className="h-12 rounded-xl bg-background text-base"
              disabled={busy !== null}
              onClick={() => onAnswer("deny", note)}
            >
              {busy === "deny" && <Spinner role="presentation" aria-hidden />}
              Deny
            </Button>
            <Button
              className="h-12 rounded-xl text-base"
              disabled={busy !== null}
              onClick={() => onAnswer("approve", note)}
            >
              {busy === "approve" && (
                <Spinner role="presentation" aria-hidden />
              )}
              Approve
            </Button>
          </div>
          <p className="mt-2.5 text-center text-xs leading-5 text-muted-foreground num">
            {waitLine(run, stream)}
          </p>
        </div>
      </div>
    </Screen>
  )
}

/**
 * The phone approval screen (spec 7). A notification opens it. It asks for
 * one answer at a time, and after the last answer the same screen is the run
 * view.
 */
export function PhoneApproval({ runId }: { runId: string }) {
  const client = useQueryClient()
  const run = useRun(runId)
  const agents = useAgents()
  const { view, connection } = useRunStream(runId)
  const answer = useAnswerApproval(runId)
  // The approvals that this screen answered. The stream brings each answer a
  // moment later, and the next call must show at once.
  const [answered, setAnswered] = React.useState<ReadonlySet<string>>(new Set())

  const rowState = run.data?.run.state
  // The agent comes with the row and stays the same, so it does not run the
  // effect a second time.
  const agentId = run.data?.run.agentId
  const streamState = view.state
  const ended = view.ended
  React.useEffect(() => {
    // The row of a run that ended does not change again.
    if (rowState === undefined || ENDED.includes(rowState)) return
    // The stream is ahead of the run row: the run went on, or it ended. The
    // row holds the end time, the cost and the failed step. Of all that the
    // refresh loads, only the state of the row runs this effect again, so
    // the refresh stops when the row is level with the stream.
    if (ended || (streamState !== null && streamState !== rowState)) {
      runChanged(client, { runId, agentId })
    }
  }, [ended, streamState, rowState, client, runId, agentId])

  const missing =
    connection === "not_found" ||
    (run.error instanceof ApiRequestError && run.error.status === 404)
  if (missing) {
    return (
      <Notice heading="This run was not found">
        <p className="mt-1.5 text-sm leading-5 text-muted-foreground">
          The link has no run behind it. Home lists the runs that wait for you.
        </p>
      </Notice>
    )
  }
  if (run.data === undefined) {
    if (run.isPending) return <Loading />
    return (
      <Notice heading="The run did not load">
        <p
          role="alert"
          className="mt-1.5 text-sm leading-5 text-muted-foreground"
        >
          {run.error?.message}
        </p>
      </Notice>
    )
  }

  const row = run.data.run
  const state = runStateOf(row, view)
  const cards = state === "waiting" ? approvalCards(view.steps) : NO_CARDS
  // The calls with no answer, in their order. The owner answers the first.
  const open = view.steps
    .filter((s) => cards.get(s.step) === "open")
    .map((s) => s.approval)
    .filter((a) => a != null && !(a.id !== null && answered.has(a.id)))
  const current = open[0]
  const error = answer.isError ? answer.error.message : null
  // The approval of the last answer, for an error that shows at a later call.
  const errorAt = answer.isError ? answer.variables.approvalId : null

  if (current == null) {
    // An answer of this screen that did not count stays in view.
    if (error !== null) {
      return <NothingWaits run={row} stream={view} error={error} />
    }
    if (answered.size > 0) {
      const agent = agents.data?.find((entry) => entry.id === row.agentId)
      return (
        <Screen>
          <RunView
            run={row}
            failedRequest={run.data.failedRequest}
            view={view}
            agentModel={agent?.kind === "agent" ? agent.model : null}
            connection={connection}
          />
        </Screen>
      )
    }
    // The row says that the run waits, and the stream did not reach the
    // call yet.
    if (row.state === "waiting" && view.state !== "waiting") return <Loading />
    // The stored approval comes a moment after the call, and only it opens
    // a card.
    if (
      state === "waiting" &&
      view.steps.some(
        (s) => s.approval?.state === "pending" && s.approval.id === null,
      )
    ) {
      return <Loading />
    }
    return <NothingWaits run={row} stream={view} error={null} />
  }
  // approvalCards opens a card only for a stored approval, which has the id.
  const { id } = current
  if (id === null) return <Loading />

  return (
    <ReviewProvider>
      <Ask
        // A new call starts with an empty note.
        key={id}
        run={row}
        stream={view}
        approval={{ ...current, id }}
        position={cards.size - open.length + 1}
        total={cards.size}
        busy={answer.isPending ? answer.variables.decision : null}
        error={
          error === null || errorAt === id
            ? error
            : `Your answer to the call before did not count. ${error}`
        }
        onAnswer={(decision, note) => {
          if (answer.isPending) return
          const text = note.trim()
          answer.mutate(
            {
              approvalId: id,
              decision,
              ...(text === "" ? {} : { note: text }),
            },
            {
              onSuccess: () => setAnswered((before) => new Set(before).add(id)),
            },
          )
        }}
      />
    </ReviewProvider>
  )
}
