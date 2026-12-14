import { describe, expect, test } from "bun:test"

import { approvalUrl, runUrl, startNotifier } from "./notifier"

import type { BudgetNotice } from "../budget/enforce"
import type { RunRecord } from "../db/runs"
import type { ExecutorNotice } from "../runs/executor"
import type { Notification, NotificationChannel } from "./channel"

// A source that the test drives, and a channel that records what it got.
function setup(
  options: {
    failWith?: Error
    handoffOf?: (run: RunRecord) => { label: string; agentId: string } | null
  } = {},
) {
  const listeners = new Set<(notice: ExecutorNotice) => void>()
  const sent: Notification[] = []
  const logs: string[] = []
  const channel: NotificationChannel = {
    name: "fake",
    async send(notification) {
      if (options.failWith !== undefined) throw options.failWith
      sent.push(notification)
    },
  }
  startNotifier({
    source: {
      subscribeAll(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    channel,
    log: (line) => logs.push(line),
    // A queued hold waits for the others of its group this long.
    budgetGroupMs: 1,
    ...(options.handoffOf === undefined
      ? {}
      : { handoffOf: options.handoffOf }),
  })
  const emit = (notice: ExecutorNotice) => {
    for (const listener of listeners) listener(notice)
  }
  return { emit, sent, logs }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Waits until `count` notifications went out, or 2s. */
async function sentCount(sent: Notification[], count: number) {
  const end = Date.now() + 2000
  while (sent.length < count && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  await flush()
}

function approvalNotice(
  overrides: { id?: string; toolName?: string; runId?: string } = {},
): ExecutorNotice {
  return {
    type: "event",
    runId: overrides.runId ?? "run-1",
    agentId: "digest",
    event: {
      type: "approval",
      id: overrides.id ?? "ap-1",
      step: 2,
      toolName: overrides.toolName ?? "demo.send_mail",
      toolUseId: "tu-1",
      input: { to: "SECRET-INPUT" },
      reason: null,
      question: "Send the weekly mail?",
      effect: "Sends a mail.",
      fields: [{ label: "to", value: "SECRET-FIELD" }],
      body: "SECRET-BODY",
      calls: 1,
      state: "pending",
    },
  } as unknown as ExecutorNotice
}

const budget: BudgetNotice = {
  reason: "agent",
  action: "ask",
  spentUsd: 4.5,
  limitUsd: 5,
  window: null,
  utilization: null,
  ceiling: null,
  resumeAt: null,
}

function failedRun(overrides: Partial<RunRecord> = {}): ExecutorNotice {
  return {
    type: "state",
    run: {
      id: "run-9",
      agentId: "digest",
      number: 7,
      state: "failed",
      failedStep: 3,
      failureMessage: "SECRET-TOOL-OUTPUT",
      ...overrides,
    } as RunRecord,
  }
}

function succeededRun(notify: boolean): ExecutorNotice {
  return {
    type: "state",
    notify,
    run: {
      id: "run-11",
      agentId: "watcher",
      number: 4,
      state: "succeeded",
      title: "Check of example/app",
      resultSentence: "example/app: test failed on main: a missing file",
    } as RunRecord,
  }
}

describe("the notifier", () => {
  test("sends for an approval: agent, question, call, and a link to its screen", async () => {
    const { emit, sent } = setup()
    emit(approvalNotice())
    await flush()
    expect(sent).toEqual([
      {
        title: "Approval needed: digest",
        body: "Send the weekly mail? (demo.send_mail)",
        url: "/approve/run-1",
        runId: "run-1",
      },
    ])
    expect(approvalUrl("run-1")).toBe("/approve/run-1")
  })

  test("sends once for one approval, never for a budget approval, and again after the run ends", async () => {
    const { emit, sent } = setup()
    emit(approvalNotice())
    emit(approvalNotice())
    emit(approvalNotice({ id: "ap-2", toolName: "budget" }))
    await flush()
    expect(sent).toHaveLength(1)

    // The keys of a run go when the run ends, so the same key sends again.
    emit({
      type: "state",
      run: { id: "run-1", agentId: "digest", state: "succeeded" } as RunRecord,
    })
    emit(approvalNotice())
    await flush()
    expect(sent).toHaveLength(2)
  })

  test("sends for a budget stop, with the approval screen when the run asks and the run page for a queued hold", async () => {
    const { emit, sent } = setup()
    emit({ type: "budget", runId: "run-1", agentId: "digest", budget })
    emit({ type: "budget", runId: "run-1", agentId: "digest", budget })
    await flush()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.title).toBe("digest used its weekly budget")
    expect(sent[0]?.body).toContain("$4.50 of $5.00")
    expect(sent[0]?.url).toBe(approvalUrl("run-1"))

    // A queued hold opens the run page.
    emit({
      type: "budget",
      runId: "run-3",
      agentId: "digest",
      budget: { ...budget, action: "queued" },
    })
    await sentCount(sent, 2)
    expect(sent[1]?.url).toBe(runUrl("run-3"))
  })

  // Bug: the account ceiling holds every plan-pool agent, and the owner gets
  // one push for each held run, each titled with one agent.
  test("the queued holds of one account limit make one push that names each agent", async () => {
    const { emit, sent } = setup()
    const ceiling: BudgetNotice = {
      reason: "ceiling",
      action: "queued",
      spentUsd: null,
      limitUsd: null,
      window: "seven_day",
      utilization: 0.94,
      ceiling: 0.9,
      resumeAt: "2026-12-10T14:00:00.000Z",
    }
    const hold = (runId: string, agentId: string): ExecutorNotice => ({
      type: "budget",
      runId,
      agentId,
      runNumber: 1,
      budget: ceiling,
    })
    emit(hold("run-1", "coding-agent"))
    emit(hold("run-2", "ci-triage"))
    emit(hold("run-3", "coding-agent"))
    await sentCount(sent, 1)
    // A later hold of the same limit and reset time sends no new push.
    emit(hold("run-4", "docs-agent"))
    await flush()

    expect(sent).toHaveLength(1)
    expect(sent[0]?.title).toBe("Account at 94%: agent runs wait")
    expect(sent[0]?.body).toContain(
      "Your Claude account used 94% of its 7-day window. Agents stop at 90%. coding-agent and ci-triage wait until",
    )
    expect(sent[0]?.url).toBe("/runs")
  })

  test("a second budget ask of the same kind in one run sends again", async () => {
    const { emit, sent } = setup()
    for (const id of ["ap-b1", "ap-b2"]) {
      emit(approvalNotice({ id, toolName: "budget" }))
      emit({ type: "budget", runId: "run-1", agentId: "digest", budget })
      // The same ask again for the same approval stays one notification.
      emit({ type: "budget", runId: "run-1", agentId: "digest", budget })
    }
    await flush()
    expect(sent).toHaveLength(2)
  })

  test("sends for a failed run, with no failure message", async () => {
    const { emit, sent } = setup()
    emit(failedRun())
    emit(failedRun())
    emit(failedRun({ id: "run-10", state: "running" }))
    await flush()
    expect(sent).toEqual([
      {
        title: "Run failed: digest",
        body: "Run 7 of digest failed at step 3.",
        url: "/runs/run-9",
        runId: "run-9",
      },
    ])
  })

  // The bug: a run finds a broken check and the phone gets nothing, gets it
  // two times, or gets it with no way to open the run.
  test("sends once for a passed run that asks: its title, its sentence and its page", async () => {
    const { emit, sent } = setup()
    emit(succeededRun(true))
    emit(succeededRun(true))
    await flush()
    expect(sent).toEqual([
      {
        title: "Check of example/app",
        body: "example/app: test failed on main: a missing file",
        url: "/runs/run-11",
        runId: "run-11",
      },
    ])
  })

  // Findings spec 5.9: ci-triage offered "Fix it" 22 times, and the owner
  // never knew, as the push named no handoff and opened no form.
  test("the owner never sees a handoff in the push", async () => {
    const { emit, sent } = setup({
      handoffOf: (run) =>
        run.id === "run-11" ? { label: "Fix it", agentId: "builder" } : null,
    })
    emit(succeededRun(true))
    await flush()
    expect(sent).toEqual([
      {
        title: "Check of example/app",
        body: "example/app: test failed on main: a missing file\nFix it: tap to hand it to builder.",
        url: "/runs/run-11?handoff=open",
        runId: "run-11",
      },
    ])
  })

  // The bug: each passed run, such as a repeat of a failure, wakes the phone.
  test("sends nothing for a passed run that does not ask", async () => {
    const { emit, sent } = setup()
    emit(succeededRun(false))
    await flush()
    expect(sent).toEqual([])
  })

  test("a channel failure is logged and never thrown", async () => {
    const { emit, logs } = setup({ failWith: new Error("push service down") })
    expect(() => emit(failedRun())).not.toThrow()
    await flush()
    expect(logs).toEqual(["The fake notification failed: push service down"])
  })
})
