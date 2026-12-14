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

import { isTerminalState } from "../runs/lifecycle"
import { needsHumanNotice } from "../tickets/notices"
import { createBudgetPusher } from "./budget-push"
import { approvalUrl, runUrl } from "./urls"

import type { RunRecord } from "../db/runs"
import type { ExecutorNotice } from "../runs/executor"
import type { NotificationChannel } from "./channel"

export { approvalUrl, runUrl }

export type Notifier = { stop(): void }

/** The handoff button that a passed run offers: its text and its agent. */
export type PushHandoff = { label: string; agentId: string }

/**
 * The push of a passed run that asks (M2 spec 5.5). With a handoff offer,
 * the body gets a second line, and a tap opens the handoff form on the run
 * page (findings spec 5.9).
 */
export function passedRunPush(
  run: Pick<RunRecord, "id" | "title" | "resultSentence">,
  handoff: PushHandoff | null,
): { title: string; body: string; url: string } {
  const sentence = run.resultSentence ?? ""
  if (handoff === null) {
    return { title: run.title, body: sentence, url: runUrl(run.id) }
  }
  const line = `${handoff.label}: tap to hand it to ${handoff.agentId}.`
  return {
    title: run.title,
    body: sentence === "" ? line : `${sentence}\n${line}`,
    url: `${runUrl(run.id)}?handoff=open`,
  }
}

type Source = {
  subscribeAll(listener: (notice: ExecutorNotice) => void): () => void
}

export function startNotifier(options: {
  source: Source
  channel: NotificationChannel
  log?: (line: string) => void
  /** How long a queued budget hold waits for the others of its group. */
  budgetGroupMs?: number
  /**
   * The handoff that a passed run offers, or null. The registry knows the
   * button of each agent. With none, a push names no handoff.
   */
  handoffOf?: (run: RunRecord) => PushHandoff | null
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
    url: string,
  ): void {
    const keys = sent.get(runId) ?? new Set<string>()
    if (keys.has(key)) return
    keys.add(key)
    sent.set(runId, keys)
    deliver(title, body, url, runId)
  }

  // A push with a run is only about that run. A device that shows the run
  // already gets none.
  function deliver(
    title: string,
    body: string,
    url: string,
    runId?: string,
  ): void {
    // Never awaited, and never thrown: a slow or broken channel must not
    // slow or break a run.
    void Promise.resolve()
      .then(() =>
        channel.send({
          title,
          body,
          url,
          ...(runId === undefined ? {} : { runId }),
        }),
      )
      .catch((error: unknown) => {
        log(
          `The ${channel.name} notification failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      })
  }

  const budgetPusher = createBudgetPusher({
    deliver: (push) => deliver(push.title, push.body, push.url),
    ...(options.budgetGroupMs === undefined
      ? {}
      : { groupMs: options.budgetGroupMs }),
  })

  const unsubscribe = source.subscribeAll((notice) => {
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
          approvalUrl(notice.runId),
        )
        return
      }
      case "budget": {
        const { budget } = notice
        // Only an ask has an approval. A queued hold and a pause have none.
        const approval =
          budget.action === "ask" ? budgetApproval.get(notice.runId) : undefined
        budgetPusher.push({
          runId: notice.runId,
          agentId: notice.agentId,
          ...(notice.runNumber === undefined
            ? {}
            : { runNumber: notice.runNumber }),
          budget,
          ...(approval === undefined ? {} : { approvalId: approval }),
        })
        return
      }
      case "state": {
        const { run, ticket } = notice
        if (run.state === "running" || isTerminalState(run.state)) {
          budgetPusher.release(run.id)
        }
        if (ticket?.state === "needs_human") {
          if (claimEnd(run.id)) {
            const ask = needsHumanNotice(ticket, runUrl(run.id))
            deliver(ask.title, ask.body, runUrl(run.id), run.id)
          }
        } else if (run.state === "failed" && claimEnd(run.id)) {
          deliver(
            `Run failed: ${run.agentId}`,
            `Run ${run.number} of ${run.agentId} failed${
              run.failedStep === null ? "" : ` at step ${run.failedStep}`
            }.`,
            runUrl(run.id),
            run.id,
          )
        }
        if (
          run.state === "succeeded" &&
          notice.notify &&
          ticket?.state !== "needs_human" &&
          claimEnd(run.id)
        ) {
          const push = passedRunPush(run, options.handoffOf?.(run) ?? null)
          deliver(push.title, push.body, push.url, run.id)
        }
        if (isTerminalState(run.state)) {
          sent.delete(run.id)
          budgetApproval.delete(run.id)
        }
        return
      }
    }
  })
  return {
    stop() {
      unsubscribe()
      budgetPusher.stop()
    },
  }
}
