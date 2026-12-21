// The agent's plan (thread screens spec 5.5, issue 08): the todo list that
// the agent keeps for itself, as plain data for the plan line above the
// composer. Claude writes it with either tool: `TodoWrite`, whose input holds
// the whole list each time, or `TaskCreate` and `TaskUpdate`, which newer
// Claude Code uses and which `taskList` of ./outline reads. The last call of
// either tool gives the plan. Codex and ACP give it as a `plan` event (more
// drivers spec 5.9): the last `plan` event of the thread is the plan, and
// it wins over the Claude tools. No React and no DOM, so `bun test` covers
// it.
import { taskList, type TaskStatus } from "./outline"

import type { PlanEvent } from "../protocol"
import type { StreamStep } from "./run-stream"
import type { ThreadEntry } from "./thread-log"
import type { ThreadTurn } from "./thread-turns"

/** The state of an item. Only a `plan` event gives `cancelled`. */
export type PlanStatus = TaskStatus | "cancelled"

export type PlanItem = { subject: string; status: PlanStatus }

export type AgentPlan = {
  items: PlanItem[]
  /** The count of items that are done. A cancelled item is not done. */
  done: number
  /** The item that runs now: the first one in progress. */
  current: PlanItem | null
  /** The explanation of the agent, from a `plan` event. */
  note?: string
}

const TASK_TOOLS = new Set(["TaskCreate", "TaskUpdate"])

function planStatus(value: unknown): TaskStatus | null {
  return value === "pending" || value === "in_progress" || value === "completed"
    ? value
    : null
}

/** The items of a `TodoWrite` input, or null when it holds no list. */
function todoItems(input: StreamStep["input"]): PlanItem[] | null {
  const todos = input?.todos
  if (!Array.isArray(todos)) return null
  const items: PlanItem[] = []
  for (const todo of todos) {
    if (typeof todo !== "object" || todo === null || Array.isArray(todo)) {
      continue
    }
    const subject = typeof todo.content === "string" ? todo.content : ""
    const status = planStatus(todo.status)
    if (subject === "" || status === null) continue
    items.push({ subject, status })
  }
  return items
}

function summarize(items: PlanItem[], note?: string): AgentPlan {
  return {
    items,
    done: items.filter((item) => item.status === "completed").length,
    current: items.find((item) => item.status === "in_progress") ?? null,
    ...(note === undefined ? {} : { note }),
  }
}

/** The last `plan` event of the entries, with the turn that wrote it. */
function lastPlanEvent(
  entries: readonly ThreadEntry[],
): { event: PlanEvent; turn: string | null } | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry?.event.type === "plan") {
      return { event: entry.event as PlanEvent, turn: entry.turn }
    }
  }
  return null
}

/**
 * The last plan of the steps, oldest step first. Null when no plan call
 * came, or when the last plan has no items.
 */
export function agentPlan(steps: readonly StreamStep[]): AgentPlan | null {
  let items: PlanItem[] | null = null
  let tasksLast = false
  for (const step of steps) {
    if (step.kind !== "tool" || step.isError) continue
    if (step.toolName === "TodoWrite") {
      const todos = todoItems(step.input)
      if (todos !== null) {
        items = todos
        tasksLast = false
      }
    } else if (step.toolName !== null && TASK_TOOLS.has(step.toolName)) {
      tasksLast = true
    }
  }
  if (tasksLast) {
    items = taskList(steps).map(({ subject, status }) => ({ subject, status }))
  }
  if (items === null || items.length === 0) return null
  return summarize(items)
}

/**
 * The steps of the agent of the thread in a turn. The plan of a subagent is
 * not the plan of the thread.
 */
function stepsOf(turn: ThreadTurn): StreamStep[] {
  return turn.steps
    .map(({ step }) => step)
    .filter((step) => step.parentToolUseId === null)
}

/**
 * The plan that the plan line shows, from the turns of a thread. Null when
 * the thread has no plan, and when each item is done and the turn that
 * finished it ended.
 */
export function threadPlan(
  turns: readonly ThreadTurn[],
  entries: readonly ThreadEntry[] = [],
): AgentPlan | null {
  const written = lastPlanEvent(entries)
  const plan =
    written === null
      ? agentPlan(turns.flatMap(stepsOf))
      : eventPlan(written.event)
  if (plan === null) return null
  // An item that is cancelled is finished, as an item that is done.
  const open = plan.items.some(
    (item) => item.status === "pending" || item.status === "in_progress",
  )
  if (open) return plan
  // A plan with each item done shows only in the turn that finished it,
  // while that turn runs. A later turn with no plan call does not bring it
  // back.
  const last = turns.at(-1)
  if (last === undefined || !last.running) return null
  if (written !== null) return written.turn === last.id ? plan : null
  return stepsOf(last).some(isPlanCall) ? plan : null
}

/** The plan of a `plan` event. Null when it holds no items. */
function eventPlan(event: PlanEvent): AgentPlan | null {
  // An empty plan event means the agent cleared its plan, so it does not
  // fall back to the Claude task tools.
  if (event.items.length === 0) return null
  const note = event.note?.trim()
  return summarize(
    event.items.map(({ text, state }) => ({ subject: text, status: state })),
    note === undefined || note === "" ? undefined : note,
  )
}

function isPlanCall(step: StreamStep): boolean {
  return (
    step.kind === "tool" &&
    !step.isError &&
    step.toolName !== null &&
    (step.toolName === "TodoWrite" || TASK_TOOLS.has(step.toolName))
  )
}
