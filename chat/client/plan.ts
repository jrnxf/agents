// The agent's plan (thread screens spec 5.5, issue 08): the todo list that
// the agent keeps for itself, as plain data for the plan line above the
// composer. Claude writes it with either tool: `TodoWrite`, whose input holds
// the whole list each time, or `TaskCreate` and `TaskUpdate`, which newer
// Claude Code uses and which `taskList` of ./outline reads. The last call of
// either tool gives the plan. No React and no DOM, so `bun test` covers it.
import { taskList, type TaskStatus } from "./outline"

import type { StreamStep } from "./run-stream"
import type { ThreadTurn } from "./thread-turns"

export type PlanItem = { subject: string; status: TaskStatus }

export type AgentPlan = {
  items: PlanItem[]
  /** The count of items that are done. */
  done: number
  /** The item that runs now: the first one in progress. */
  current: PlanItem | null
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
  return {
    items,
    done: items.filter((item) => item.status === "completed").length,
    current: items.find((item) => item.status === "in_progress") ?? null,
  }
}

/**
 * The plan that the plan line shows, from the turns of a thread. Null when
 * the thread has no plan, and when each item is done and the turn ended.
 */
export function threadPlan(turns: readonly ThreadTurn[]): AgentPlan | null {
  // A plan of a subagent is not the plan of the agent of the thread.
  const steps = turns.flatMap((turn) =>
    turn.steps
      .map(({ step }) => step)
      .filter((step) => step.parentToolUseId === null),
  )
  const plan = agentPlan(steps)
  if (plan === null) return null
  const running = turns.at(-1)?.running ?? false
  if (!running && plan.done === plan.items.length) return null
  return plan
}
