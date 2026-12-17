// The budget at work (spec 5.10, criteria 19 to 21). The rules are in
// rules.ts. This file reads the numbers from the database and the live
// streams, and gives the executor its answers:
//
// - checkStart(): the check of a new run before it takes a slot. A held run
//   stays `queued` and the executor parks it off the queue.
// - openStream(): the check at the next step of a live run. It wraps the
//   decider of the stream, so it sees each tool call, `auto` calls too. At
//   the budget or the ceiling it defers the call, and the end of the stream
//   opens one budget approval (the approval path of T26): approve lets the
//   run go on past it, deny stops the run.
// - A rejection by the plan pauses the run: a budget approval with a
//   resume time. The service approves it by itself at that time, and the
//   run resumes on the same session (the resume path of T26 and T31). The
//   row survives a restart, and recover() sets its timer again.
//
// The executor tells the listeners about each hold, ask and pause with a
// "budget" notice (BudgetNotice). The phone notifications (T36) hang off it.

import {
  answerApproval,
  listApprovals,
  listTimedApprovals,
  type AnswerResult,
  type ApprovalRecord,
  type NewApproval,
} from "../db/approvals"
import { listBudgetOverrides } from "../db/budget-overrides"
import { latestWindowSamples, sumCostByAgent } from "../db/usage"
import { holdCause, holdLimits } from "./hold"
import {
  budgetOf,
  ceilingState,
  estimateCostUsd,
  isLongPrompt,
  liveDecision,
  nextRecheck,
  pauseUntil,
  promptTokens,
  startDecision,
  type AgentBudget,
  type BudgetReason,
  type BudgetView,
  type CeilingState,
  type LiveSpend,
} from "./rules"
import { planBudgetWindow } from "./samples"

import type { ApprovalField, StoredEvent } from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"
import type { RunRecord } from "../db/runs"
import type { Agent, Pool } from "../define"
import type { FailureCause, LimitRecord } from "../runs/failure-cause"
import type { RunOutcome, ToolDecider } from "../runtime/runner"

/**
 * What the owner hears about the budget. T36 sends it to the phone. It is
 * not a stored event: a queued run has no stream yet, so an event of the
 * service would take the seq that its first stream needs. The approval of
 * an ask or a pause is the stored record.
 */
export type BudgetNotice = {
  /**
   * The budget of the agent, the global ceiling, the agent share of the plan
   * ("agent-share"), the API cap ("api-cap"), or a rejection by the plan.
   */
  reason: BudgetReason | "rejected"
  /**
   * - queued: a new run stays `queued` until the budget frees up.
   * - ask: a live run waits for the owner at its next step.
   * - paused: the plan rejected the run, which resumes at `resumeAt`.
   */
  action: "queued" | "ask" | "paused"
  /**
   * The spend and the budget in USD, for the reasons "agent" (one agent),
   * "agent-share" (all plan-pool agents) and "api-cap" (all API-pool agents).
   */
  spentUsd: number | null
  limitUsd: number | null
  /** The plan window, its utilization and the ceiling, for "ceiling". */
  window: string | null
  utilization: number | null
  ceiling: number | null
  /**
   * When the hold can end (the end of the period or of the window), or when
   * the paused run resumes. Null when no time is known. ISO 8601.
   */
  resumeAt: string | null
  /**
   * The limit records of a hold (docs/specs/run-failure.md): the held one,
   * and the other budget limits of the agent. Absent for an ask or a pause.
   */
  limits?: LimitRecord[]
  /** The pool of the agent. Absent for a pause, which is the plan pool. */
  pool?: Pool
}

/** The sample of a window that rejected a query. resetsAt is in unix seconds. */
export type Rejection = {
  window: string | null
  utilization: number | null
  resetsAt: number | null
}

/** The cost of one live stream so far. An estimate (see createMeter). */
export type Meter = {
  observe(event: StoredEvent): void
  usd(): number
  /** The part of usd() that the results of the queries settled. */
  settledUsd(): number
  /** The rejection by the plan that the stream saw, or null. */
  rejection(): Rejection | null
}

/**
 * The meter of one stream. Each `cost` event gives the cost of a query from
 * its result. The open query has no cost yet, so its `step.usage` events
 * count at the input price of the model (rules.ts). The count lags the
 * model by about one call: the decider of a call runs before the final
 * usage of that call, and the side calls of the SDK show only in the
 * result.
 */
export function createMeter(model: string): Meter {
  let current = model
  let settled = 0
  let pending = 0
  // Only the first step of a model call has the prompt tokens (map-events.ts),
  // so the later steps of the call take the price class of that first step.
  let longPrompt = false
  // The windows whose latest sample rejected the query, by window name.
  const rejected = new Map<string, Rejection>()
  return {
    observe(event) {
      switch (event.type) {
        case "run.start":
          current = event.model
          break
        case "step.usage":
          if (promptTokens(event) > 0) longPrompt = isLongPrompt(current, event)
          pending += estimateCostUsd(current, event, longPrompt)
          break
        case "cost":
          settled += event.queryCostUsd
          pending = 0
          longPrompt = false
          break
        case "rate_limit.sample": {
          // Only the status of a window says that it rejected the query.
          // overageStatus is not read: every recording names it "rejected".
          const key = event.window ?? ""
          if (event.status !== "rejected") {
            // A later sample of the same window that is open again ends its
            // rejection. A failure after it has another cause.
            rejected.delete(key)
            break
          }
          // A rejected sample with no later reset time keeps the one before.
          const before = rejected.get(key)
          if (
            before === undefined ||
            (event.resetsAt !== null &&
              (before.resetsAt === null || event.resetsAt > before.resetsAt))
          ) {
            rejected.set(key, {
              window: event.window,
              utilization: event.utilization,
              resetsAt: event.resetsAt,
            })
          }
          break
        }
        default:
          break
      }
    },
    usd: () => settled + pending,
    settledUsd: () => settled,
    rejection() {
      // The window that resets last holds the run the longest.
      let latest: Rejection | null = null
      for (const entry of rejected.values()) {
        if (
          latest === null ||
          (entry.resetsAt !== null &&
            (latest.resetsAt === null || entry.resetsAt > latest.resetsAt))
        ) {
          latest = entry
        }
      }
      return latest
    },
  }
}

export type StartCheck =
  | { kind: "start" }
  | {
      kind: "hold"
      /** Null when the owner heard about this hold already. */
      notice: BudgetNotice | null
      /** When to check the held runs again with no other event. */
      recheckAt: Date
    }

/** What the end of a stream must do for the budget. */
export type BudgetStop = {
  approval: NewApproval
  notice: BudgetNotice
  /** The calls that the budget deferred. They get no call approval. */
  deferredIds: ReadonlySet<string>
}

/** The budget side of one live stream. */
export type BudgetStream = {
  /** The decider of the stream, around the decider of the approvals. */
  decide: ToolDecider
  observe(event: StoredEvent): void
  /** What the outcome of the stream needs from the budget, or null. */
  stop(outcome: RunOutcome): BudgetStop | null
  /** The USD that the results of this stream settled. */
  settledUsd(): number
  /** The stream ended: its spend is in the run row now. */
  close(): void
}

export type Enforcer = {
  /**
   * The spend of the live streams, which the run rows do not hold yet. The
   * Usage screen adds it to the stored sums, so it shows what this enforcer
   * counts.
   */
  liveSpend: LiveSpend
  checkStart(run: RunRecord, agent: Agent): Promise<StartCheck>
  /**
   * The cause of the budget hold of a queued run, from its last check. Its
   * held limit lists the other agents that the same limit holds now. Null
   * for a run that the budget does not hold.
   */
  hold(runId: string): FailureCause | null
  /** The reason of the budget hold of a queued run, or undefined. */
  heldReason(runId: string): BudgetReason | undefined
  /** Drops what the enforcer keeps for a run that left the queue. */
  forget(runId: string): void
  /**
   * With `costFromProxy`, the stream counts no spend of its own: `claude`
   * runs in the sandbox, so its stream is not trusted, and the model proxy
   * gives the spend of the run (M4 6.11), as the stored sums and
   * `EnforcerDeps.proxySpend`. The stream still gives the end of a query
   * that the plan rejected, from the samples that the proxy writes in it.
   */
  openStream(
    run: RunRecord,
    agent: Agent,
    inner: ToolDecider,
    options?: { costFromProxy?: boolean },
  ): BudgetStream
  /** Sets the timer of a paused run. */
  arm(approval: Pick<ApprovalRecord, "id" | "resumeAt">): void
  /** Sets the timers of the paused runs in the store, at the start. */
  recover(): Promise<void>
  /** Clears the timers. */
  close(): void
}

export type EnforcerDeps = {
  db: Db
  /** `config.planCeiling`. */
  planCeiling: number
  /** `config.agentPlanUsdPerWeek`. Undefined: no agent share cap. */
  agentPlanUsdPerWeek?: number
  /** `config.apiCreditMonthlyUsd`. */
  apiCreditMonthlyUsd: number
  /**
   * The spend of the sandbox runs that the run rows do not hold yet: the
   * `pending` of the model proxy. Default: none.
   */
  proxySpend?: LiveSpend
  now: () => Date
  log: (message: string) => void
  /** The first wait before a retry of the end of a pause. Default 1 second. */
  retryBaseMs?: number
  /** The service approved a paused run at its resume time. */
  onAnswered: (result: Extract<AnswerResult, { kind: "answered" }>) => void
}

// setTimeout takes at most 2^31 - 1 ms (about 24 days).
const maxTimerMs = 2 ** 31 - 1

// The end of a pause that fails (a database error, or a run that is not yet
// waiting) tries again after 1 s, 2 s, 4 s and so on, to at most 5 minutes
// between tries. After 12 tries it stops, and the next start finds the pause
// again (recover).
const defaultRetryBaseMs = 1000
const maxRetryMs = 5 * 60 * 1000
const maxResumeTries = 12

function usd(value: number): string {
  return `$${value.toFixed(2)}`
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

function describeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

type Reading = { budget: AgentBudget; view: BudgetView }

function agentNotice(
  action: "queued" | "ask",
  { budget, view }: Reading,
  now: Date,
): BudgetNotice {
  const ends = budget.period.end.getTime() > now.getTime()
  return {
    reason: "agent",
    action,
    spentUsd: view.spentUsd,
    limitUsd: view.limitUsd,
    window: null,
    utilization: null,
    ceiling: null,
    resumeAt:
      action === "queued" && ends ? budget.period.end.toISOString() : null,
  }
}

function ceilingNotice(
  action: "queued" | "ask",
  ceiling: Extract<CeilingState, { reached: true }>,
  planCeiling: number,
): BudgetNotice {
  return {
    reason: "ceiling",
    action,
    spentUsd: null,
    limitUsd: null,
    window: ceiling.window,
    utilization: ceiling.utilization,
    ceiling: planCeiling,
    resumeAt:
      action === "queued" ? (ceiling.resetsAt?.toISOString() ?? null) : null,
  }
}

function capNotice(
  action: "queued" | "ask",
  reason: "agent-share" | "api-cap",
  { budget, view }: Reading,
  now: Date,
): BudgetNotice {
  const ends = budget.period.end.getTime() > now.getTime()
  return {
    reason,
    action,
    spentUsd: view.poolCap.spentUsd,
    limitUsd: view.poolCap.limitUsd,
    window: null,
    utilization: null,
    ceiling: null,
    resumeAt:
      action === "queued" && ends ? budget.period.end.toISOString() : null,
  }
}

/** The notice of a hold or an ask, by its reason. */
function noticeOf(
  action: "queued" | "ask",
  reason: BudgetReason,
  reading: Reading,
  planCeiling: number,
  now: Date,
): BudgetNotice {
  const { view } = reading
  const pool = { pool: view.pool }
  if (reason === "ceiling" && view.ceiling.reached) {
    return { ...ceilingNotice(action, view.ceiling, planCeiling), ...pool }
  }
  if (reason === "agent-share" || reason === "api-cap") {
    return { ...capNotice(action, reason, reading, now), ...pool }
  }
  return { ...agentNotice(action, reading, now), ...pool }
}

function askApproval(
  agent: Agent,
  reason: BudgetReason,
  { budget, view }: Reading,
  planCeiling: number,
  toolUseId: string,
): NewApproval {
  const shared = {
    kind: "budget" as const,
    toolName: "budget",
    toolUseId,
    input: { budget: reason },
    matchKey: `budget:${reason}`,
    reason: null,
    body: null,
    calls: 1,
  }
  if (reason === "agent-share" || reason === "api-cap") {
    const { spentUsd, limitUsd } = view.poolCap
    const limit = limitUsd ?? 0
    const period = reason === "agent-share" ? "week" : "month"
    const who =
      reason === "agent-share" ? "The plan-pool agents" : "The API-pool agents"
    return {
      ...shared,
      question:
        reason === "agent-share"
          ? "Let this run go on past the agent share of the plan?"
          : "Let this run go on past the API cap?",
      effect: `${who} spent ${usd(spentUsd)} of their ${usd(limit)} cap for this ${period}. Approve to let this run go on to its end. Deny to stop the run.`,
      fields: [
        { label: "Spent", value: `${usd(spentUsd)} (an estimate)` },
        { label: "Cap", value: `${usd(limit)} per ${period}` },
        { label: "Period ends", value: budget.period.end.toISOString() },
      ],
    }
  }
  if (reason === "agent" || !view.ceiling.reached) {
    const period = budget.pool === "plan" ? "week" : "month"
    const fields: ApprovalField[] = [
      { label: "Spent", value: `${usd(view.spentUsd)} (an estimate)` },
      { label: "Budget", value: `${usd(view.limitUsd)} per ${period}` },
      { label: "Period ends", value: budget.period.end.toISOString() },
    ]
    return {
      ...shared,
      question: `Let ${agent.id} go on past its budget?`,
      effect: `The agent spent ${usd(view.spentUsd)} of its ${usd(view.limitUsd)} budget for this ${period}. Approve to let this run go on to its end. Deny to stop the run.`,
      fields,
    }
  }
  const { ceiling } = view
  return {
    ...shared,
    question: "Let this run go on past the plan ceiling?",
    effect: `The plan window ${ceiling.window} is at ${percent(ceiling.utilization)}, and the ceiling for the agents is ${percent(planCeiling)}. Approve to let this run go on to its end. Deny to stop the run.`,
    fields: [
      { label: "Window", value: ceiling.window },
      { label: "Used", value: percent(ceiling.utilization) },
      { label: "Ceiling", value: percent(planCeiling) },
      {
        label: "Resets",
        value: ceiling.resetsAt?.toISOString() ?? "unknown",
      },
    ],
  }
}

function pauseApproval(resumeAt: Date): NewApproval {
  const at = resumeAt.toISOString()
  return {
    kind: "budget",
    toolName: "budget",
    toolUseId: "budget:rejected",
    input: { budget: "rejected" },
    matchKey: "budget:rejected",
    reason: null,
    question: "The plan limit stopped this run. Resume it now?",
    effect: `The service resumes the run on the same session at ${at}, when the limit resets. Approve to resume it now. Deny to stop the run.`,
    fields: [{ label: "Resumes at", value: at }],
    body: null,
    calls: 1,
    resumeAt,
  }
}

/** The reasons of the budget approvals that the owner approved for a run. */
function approvedReasons(
  approvals: readonly ApprovalRecord[],
): Set<BudgetReason> {
  const reasons = new Set<BudgetReason>()
  for (const approval of approvals) {
    if (approval.kind !== "budget" || approval.state !== "approved") continue
    const reason = approval.input.budget
    if (
      reason === "agent" ||
      reason === "ceiling" ||
      reason === "agent-share" ||
      reason === "api-cap"
    ) {
      reasons.add(reason)
    }
  }
  return reasons
}

/**
 * True when the owner denied a budget approval of the last wait of the run.
 * The resume then ends the run instead.
 */
export async function budgetDenied(db: Db, runId: string): Promise<boolean> {
  const approvals = await listApprovals(db, runId)
  const lastWait = Math.max(0, ...approvals.map((approval) => approval.wait))
  return approvals.some(
    (approval) =>
      approval.wait === lastWait &&
      approval.kind === "budget" &&
      approval.state === "denied",
  )
}

/**
 * The stored spend of an agent in its budget period, and that budget. The
 * enforcer adds the spend of the live streams to it.
 */
async function storedSpend(db: Db, agent: Agent, at: Date) {
  // Only the plan pool reads the plan windows: the API period is the
  // month, and the ceiling is for the plan pool.
  const samples =
    agent.pool === "plan" ? await latestWindowSamples(db, { pool: "plan" }) : []
  const sevenDay = samples.find((s) => s.window === planBudgetWindow)
  const budget = budgetOf(agent, sevenDay?.resetsAt ?? null, at)
  const spent = await sumCostByAgent(db, {
    pool: budget.pool,
    since: budget.period.start,
  })
  return { samples, budget, spent }
}

/**
 * True when the stored spend of the agent reached its budget. A call off
 * the path of a run, such as a thread title, asks this before it spends.
 */
export async function isOverBudget(
  db: Db,
  agent: Agent,
  at: Date = new Date(),
): Promise<boolean> {
  const { budget, spent } = await storedSpend(db, agent, at)
  return (spent.get(agent.id) ?? 0) >= budget.limitUsd
}

export function createEnforcer(deps: EnforcerDeps): Enforcer {
  const { db, planCeiling, now, log } = deps
  // The meters of the live streams of each agent, and of each pool.
  const live = new Map<string, Set<Meter>>()
  const livePool = new Map<Pool, Set<Meter>>()
  // The held runs that the owner heard about.
  const notified = new Set<string>()
  // The budget holds of the queued runs, from their last check.
  const holds = new Map<
    string,
    { agentId: string; reason: BudgetReason; limits: LimitRecord[] }
  >()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let closed = false

  function liveSpend(agentId: string): number {
    let sum = deps.proxySpend?.agent(agentId) ?? 0
    for (const meter of live.get(agentId) ?? []) sum += meter.usd()
    return sum
  }

  function livePoolSpend(pool: Pool): number {
    let sum = deps.proxySpend?.pool(pool) ?? 0
    for (const meter of livePool.get(pool) ?? []) sum += meter.usd()
    return sum
  }

  async function read(agent: Agent): Promise<Reading> {
    const at = now()
    // The live spend is read before the stored sums. A record that is
    // written between the two reads then counts twice for a moment, and is
    // never missed.
    const agentLive = liveSpend(agent.id)
    const poolLive = livePoolSpend(agent.pool)
    const { samples, budget, spent } = await storedSpend(db, agent, at)
    // The rolling 7 days end now: a run created at this moment counts too.
    let poolSpent = poolLive
    for (const cost of spent.values()) poolSpent += cost
    return {
      budget,
      view: {
        pool: budget.pool,
        atBudget: budget.atBudget,
        spentUsd: (spent.get(agent.id) ?? 0) + agentLive,
        limitUsd: budget.limitUsd,
        ceiling: ceilingState(samples, planCeiling, at),
        poolCap: {
          spentUsd: poolSpent,
          limitUsd:
            budget.pool === "plan"
              ? (deps.agentPlanUsdPerWeek ?? null)
              : deps.apiCreditMonthlyUsd,
        },
      },
    }
  }

  // Approves the paused run at its resume time. A failure that can pass
  // (a database error, or a run that is not waiting yet) tries again.
  async function resume(id: string, tries: number): Promise<void> {
    if (closed) return
    let again: boolean
    try {
      const result = await answerApproval(db, id, {
        state: "approved",
        note: null,
      })
      if (result.kind === "answered") deps.onAnswered(result)
      // Any other result ends the pause: the owner answered, the run ended,
      // or the approval is gone. Only a run that is not waiting yet may wait
      // on its stream to end.
      again = result.kind === "not_waiting"
    } catch (error) {
      log(`The pause ${id} could not end: ${describeError(error)}`)
      again = true
    }
    if (!again || closed) return
    if (tries + 1 >= maxResumeTries) {
      log(`The pause ${id} gave up after ${maxResumeTries} tries.`)
      return
    }
    const base = deps.retryBaseMs ?? defaultRetryBaseMs
    const timer = setTimeout(
      () => {
        timers.delete(id)
        void resume(id, tries + 1)
      },
      Math.min(base * 2 ** tries, maxRetryMs),
    )
    timer.unref?.()
    timers.set(id, timer)
  }

  function arm(approval: Pick<ApprovalRecord, "id" | "resumeAt">): void {
    const { id, resumeAt } = approval
    if (closed || resumeAt === null) return
    clearTimeout(timers.get(id))
    const delay = Math.max(0, resumeAt.getTime() - now().getTime())
    const timer = setTimeout(
      () => {
        timers.delete(id)
        // A long pause takes more than one timer.
        if (resumeAt.getTime() > now().getTime()) {
          arm(approval)
          return
        }
        void resume(id, 0)
      },
      Math.min(delay, maxTimerMs),
    )
    timer.unref?.()
    timers.set(id, timer)
  }

  return {
    liveSpend: { agent: liveSpend, pool: livePoolSpend },

    async checkStart(run, agent) {
      const [reading, overrides] = await Promise.all([
        read(agent),
        listBudgetOverrides(db, run.id),
      ])
      const decision = startDecision(reading.view, new Set(overrides.keys()))
      // An `ask` agent at its budget starts: its live check asks at its
      // first tool call. An approval before the first stream would need a
      // stored event, and the first stream starts its seq at 1.
      if (decision.kind !== "hold") {
        notified.delete(run.id)
        holds.delete(run.id)
        return { kind: "start" }
      }
      const { view, budget } = reading
      const at = now()
      const limits = holdLimits({
        reason: decision.reason,
        view,
        budget,
        planCeiling,
        overrides,
      })
      holds.set(run.id, {
        agentId: run.agentId,
        reason: decision.reason,
        limits,
      })
      const notice: BudgetNotice = {
        ...noticeOf("queued", decision.reason, reading, planCeiling, at),
        limits,
      }
      const first = !notified.has(run.id)
      notified.add(run.id)
      const ends = budget.period.end.getTime() > at.getTime()
      return {
        kind: "hold",
        notice: first ? notice : null,
        recheckAt: nextRecheck(
          [
            view.ceiling.reached ? view.ceiling.resetsAt : null,
            ends ? budget.period.end : null,
          ],
          at,
        ),
      }
    },

    hold(runId) {
      const own = holds.get(runId)
      if (own === undefined) return null
      // The other agents that the same limit holds now. The budget of an
      // agent holds that agent alone.
      const others = new Set<string>()
      for (const held of holds.values()) {
        if (
          own.reason !== "agent" &&
          held.reason === own.reason &&
          held.agentId !== own.agentId
        ) {
          others.add(held.agentId)
        }
      }
      return holdCause(
        own.limits.map((limit) =>
          limit.held ? { ...limit, holds: [...others].toSorted() } : limit,
        ),
      )
    },

    heldReason: (runId) => holds.get(runId)?.reason,

    forget(runId) {
      holds.delete(runId)
      notified.delete(runId)
    },

    openStream(run, agent, inner, options = {}) {
      const streamMeter = createMeter(run.model ?? agent.model)
      const meter: Meter =
        options.costFromProxy === true
          ? { ...streamMeter, usd: () => 0, settledUsd: () => 0 }
          : streamMeter
      let meters = live.get(agent.id)
      if (meters === undefined) {
        meters = new Set()
        live.set(agent.id, meters)
      }
      meters.add(meter)
      let poolMeters = livePool.get(agent.pool)
      if (poolMeters === undefined) {
        poolMeters = new Set()
        livePool.set(agent.pool, poolMeters)
      }
      poolMeters.add(meter)
      let approved: Promise<Set<BudgetReason>> | null = null
      let asked: {
        reason: BudgetReason
        reading: Reading
        toolUseId: string
      } | null = null
      const deferredIds = new Set<string>()
      let closedStream = false
      const hasAsked = () => asked !== null
      // The approved reasons load once for the stream. A failed load is not
      // kept, so the next call tries again. A limit that the owner let the
      // run start past counts as approved, so the run is not asked again.
      function approvedOf(): Promise<Set<BudgetReason>> {
        if (approved === null) {
          const loaded = Promise.all([
            listApprovals(db, run.id).then(approvedReasons),
            listBudgetOverrides(db, run.id),
          ]).then(
            ([reasons, overrides]) =>
              new Set([...reasons, ...overrides.keys()]),
          )
          loaded.catch(() => {
            if (approved === loaded) approved = null
          })
          approved = loaded
        }
        return approved
      }

      return {
        async decide(call) {
          // After the ask, every later call of the stream waits too.
          if (asked !== null) {
            deferredIds.add(call.toolUseId)
            return { decision: "defer" }
          }
          // The reads run side by side.
          const [reading, reasons] = await Promise.all([
            read(agent),
            approvedOf(),
          ])
          const decision = liveDecision(reading.view, reasons)
          if (decision.kind === "go") return inner(call)
          // A parallel call may have asked while this one read. The first
          // ask stays, and this call waits for the same answer.
          if (!hasAsked()) {
            asked = {
              reason: decision.reason,
              reading,
              toolUseId: call.toolUseId,
            }
          }
          deferredIds.add(call.toolUseId)
          return { decision: "defer" }
        },
        observe(event) {
          meter.observe(event)
        },
        stop(outcome) {
          if (outcome.status === "deferred" && asked !== null) {
            const { reason, reading, toolUseId } = asked
            return {
              approval: askApproval(
                agent,
                reason,
                reading,
                planCeiling,
                toolUseId,
              ),
              notice: noticeOf("ask", reason, reading, planCeiling, now()),
              deferredIds,
            }
          }
          const rejection = meter.rejection()
          if (
            outcome.status === "failed" &&
            (outcome.failure.kind === "result" ||
              outcome.failure.kind === "model_api" ||
              outcome.failure.kind === "process") &&
            agent.pool === "plan" &&
            rejection !== null &&
            // With no session there is nothing to resume.
            outcome.sessionId !== null
          ) {
            const resumeAt = pauseUntil(rejection.resetsAt, now())
            return {
              approval: pauseApproval(resumeAt),
              notice: {
                reason: "rejected",
                action: "paused",
                spentUsd: null,
                limitUsd: null,
                window: rejection.window,
                utilization: rejection.utilization,
                ceiling: null,
                resumeAt: resumeAt.toISOString(),
              },
              deferredIds,
            }
          }
          return null
        },
        settledUsd: () => meter.settledUsd(),
        close() {
          // The executor closes a stream when its spend is in the run row,
          // and again when the run ends. The second call must not touch
          // the meters of a newer stream of the same agent.
          if (closedStream) return
          closedStream = true
          meters.delete(meter)
          if (meters.size === 0 && live.get(agent.id) === meters) {
            live.delete(agent.id)
          }
          poolMeters.delete(meter)
          if (
            poolMeters.size === 0 &&
            livePool.get(agent.pool) === poolMeters
          ) {
            livePool.delete(agent.pool)
          }
        },
      }
    },

    arm,

    async recover() {
      for (const approval of await listTimedApprovals(db)) arm(approval)
    },

    close() {
      closed = true
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    },
  }
}
