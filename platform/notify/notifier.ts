// The callers of the notification channel (spec 5.12). The notifier listens
// to the executor and sends one notification when a run needs an approval,
// when an agent reaches its budget, when a run fails, and when a passed run
// asks for one. The text holds the agent, the question and the name of the
// call. It holds no tool output, no tool input and no failure message, as
// those can carry output. The one exception (M2 spec 5.5): a passed run that
// asks sends its title and its result sentence. A ticket run whose claim
// moves to `needs_human` sends the push of the ticket in place of the push of
// the run, so the owner gets one push (ticket loop criterion 82).
//
// A channel failure goes to the log. It never reaches the run: the executor
// guards its listeners, and the send here is never awaited by the run.

import type { BudgetNotice } from "../budget/enforce"
import type { ExecutorNotice } from "../runs/executor"
import { isTerminalState } from "../runs/lifecycle"
import { needsHumanNotice } from "../tickets/notices"
import type { NotificationChannel } from "./channel"

export type Notifier = { stop(): void }

type Source = {
  subscribeAll(listener: (notice: ExecutorNotice) => void): () => void
}

/** The page of an approval, and of a run. The routes of web/src/router.tsx. */
export const approvalUrl = (runId: string) => `/approve/${runId}`
export const runUrl = (runId: string) => `/runs/${runId}`

function usd(value: number): string {
  return `$${value.toFixed(2)}`
}

/** One sentence for a budget notice. It has numbers and names only. */
function budgetSentence(budget: BudgetNotice): string {
  const spend =
    budget.spentUsd !== null && budget.limitUsd !== null
      ? ` It spent ${usd(budget.spentUsd)} of ${usd(budget.limitUsd)}.`
      : ""
  switch (budget.action) {
    case "queued":
      return `A run waits for the budget (${budget.reason}).${spend}`
    case "ask":
      return `A run asks to go on past the budget (${budget.reason}).${spend}`
    case "paused":
      return `The plan rejected a run, so it is paused (${budget.reason}).${spend}`
  }
}

export function startNotifier(options: {
  source: Source
  channel: NotificationChannel
  log?: (line: string) => void
}): Notifier {
  const { source, channel } = options
  const log = options.log ?? ((line: string) => console.warn(line))
  // One notification for each fact: a held run is checked again and again.
  // The keys of a run go when the run ends, so the map stays small.
  const sent = new Map<string, Set<string>>()
  // The newest budget approval of each run. The executor opens it before it
  // sends the budget notice, so the notice finds it here. Each budget ask of
  // a run has its own approval, so each one has its own key.
  const budgetApproval = new Map<string, string>()
  // The notice of an end state outlives its run, as a repeat of the end state
  // must not send again. A run ends one time, so a failed and a passed run
  // share the set. It holds the newest ones only.
  const endSent = new Set<string>()
  const endLimit = 1000

  /** True one time for each run. */
  function claimEnd(runId: string): boolean {
    if (endSent.has(runId)) return false
    endSent.add(runId)
    if (endSent.size > endLimit) {
      const oldest = endSent.values().next().value
      if (oldest !== undefined) endSent.delete(oldest)
    }
    return true
  }

  function send(
    runId: string,
    key: string,
    title: string,
    body: string,
    url: string
  ): void {
    const keys = sent.get(runId) ?? new Set<string>()
    if (keys.has(key)) return
    keys.add(key)
    sent.set(runId, keys)
    deliver(title, body, url)
  }

  function deliver(title: string, body: string, url: string): void {
    // Never awaited, and never thrown: a slow or broken channel must not
    // slow or break a run.
    void Promise.resolve()
      .then(() => channel.send({ title, body, url }))
      .catch((error: unknown) => {
        log(
          `The ${channel.name} notification failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      })
  }

  const stop = source.subscribeAll((notice) => {
    switch (notice.type) {
      case "event": {
        const { event } = notice
        // The budget approval has its own notification, from the budget notice.
        if (event.type !== "approval") return
        if (event.toolName === "budget") {
          budgetApproval.set(notice.runId, event.id)
          return
        }
        send(
          notice.runId,
          `approval:${event.id}`,
          `Approval needed: ${notice.agentId}`,
          `${event.question} (${event.toolName})`,
          approvalUrl(notice.runId)
        )
        return
      }
      case "budget": {
        const { budget } = notice
        // A queued hold has no approval: it is one fact for each reason.
        const approval =
          budget.action === "queued"
            ? undefined
            : budgetApproval.get(notice.runId)
        send(
          notice.runId,
          approval === undefined
            ? `budget:${budget.reason}:${budget.action}`
            : `budget:${approval}`,
          `Budget reached: ${notice.agentId}`,
          budgetSentence(budget),
          budget.action === "queued"
            ? runUrl(notice.runId)
            : approvalUrl(notice.runId)
        )
        return
      }
      case "state": {
        const { run, ticket } = notice
        if (ticket?.state === "needs_human") {
          if (claimEnd(run.id)) {
            const ask = needsHumanNotice(ticket, runUrl(run.id))
            deliver(ask.title, ask.body, runUrl(run.id))
          }
        } else if (run.state === "failed" && claimEnd(run.id)) {
          deliver(
            `Run failed: ${run.agentId}`,
            `Run ${run.number} of ${run.agentId} failed${
              run.failedStep === null ? "" : ` at step ${run.failedStep}`
            }.`,
            runUrl(run.id)
          )
        }
        if (
          run.state === "succeeded" &&
          notice.notify &&
          ticket?.state !== "needs_human" &&
          claimEnd(run.id)
        ) {
          deliver(run.title, run.resultSentence ?? "", runUrl(run.id))
        }
        if (isTerminalState(run.state)) {
          sent.delete(run.id)
          budgetApproval.delete(run.id)
        }
        return
      }
    }
  })
  return { stop }
}
