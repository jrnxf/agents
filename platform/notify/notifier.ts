// The callers of the notification channel (spec 5.12). The notifier listens
// to the executor and sends one notification when a run needs an approval,
// when an agent reaches its budget, and when a run fails. The text holds the
// agent, the question and the name of the call. It holds no tool output, no
// tool input and no failure message, as those can carry output.
//
// A channel failure goes to the log. It never reaches the run: the executor
// guards its listeners, and the send here is never awaited by the run.

import type { BudgetNotice } from "../budget/enforce"
import type { ExecutorNotice } from "../runs/executor"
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
  const sent = new Set<string>()

  function send(key: string, title: string, body: string, url: string): void {
    if (sent.has(key)) return
    sent.add(key)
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
        if (event.type !== "approval" || event.toolName === "budget") return
        send(
          `approval:${event.id}`,
          `Approval needed: ${notice.agentId}`,
          `${event.question} (${event.toolName})`,
          approvalUrl(notice.runId)
        )
        return
      }
      case "budget": {
        const { budget } = notice
        send(
          `budget:${notice.runId}:${budget.reason}:${budget.action}`,
          `Budget reached: ${notice.agentId}`,
          budgetSentence(budget),
          budget.action === "queued"
            ? runUrl(notice.runId)
            : approvalUrl(notice.runId)
        )
        return
      }
      case "state": {
        const { run } = notice
        if (run.state !== "failed") return
        send(
          `failed:${run.id}`,
          `Run failed: ${run.agentId}`,
          `Run ${run.number} of ${run.agentId} failed${
            run.failedStep === null ? "" : ` at step ${run.failedStep}`
          }.`,
          runUrl(run.id)
        )
        return
      }
    }
  })
  return { stop }
}
