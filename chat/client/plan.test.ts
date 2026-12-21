import { describe, expect, test } from "bun:test"

import { agentPlan } from "./plan"

import type { StreamStep } from "./run-stream"

function call(n: number, toolName: string, input: StreamStep["input"]) {
  return {
    step: n,
    kind: "tool",
    status: "done",
    toolName,
    toolUseId: `toolu_${n}`,
    parentToolUseId: null,
    text: "",
    input,
    partialCommand: null,
    commandShownAt: null,
    output:
      toolName === "TaskCreate" ? `Task #${n} created successfully` : "ok",
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt: null,
    turn: 1,
    openedAt: n * 1000,
    inputAt: null,
    callStartedAt: null,
    resultAt: n * 1000 + 500,
    usageAt: null,
    durationMs: 500,
    tokens: null,
    costUsd: null,
    approval: null,
    approvalRequested: false,
    reused: false,
  } satisfies StreamStep
}

const todo = (content: string, status: string) => ({
  content,
  status,
  activeForm: content,
})

describe("agentPlan", () => {
  // The risk: a reader that keeps the first TodoWrite shows a stale plan.
  test("the plan shows the first list after the agent changed it", () => {
    const plan = agentPlan([
      call(1, "TodoWrite", {
        todos: [
          todo("Read the timer", "in_progress"),
          todo("Fix it", "pending"),
        ],
      }),
      call(2, "TodoWrite", {
        todos: [
          todo("Read the timer", "completed"),
          todo("Split the lap", "in_progress"),
          todo("Run the tests", "pending"),
        ],
      }),
    ])
    expect(plan).toEqual({
      items: [
        { subject: "Read the timer", status: "completed" },
        { subject: "Split the lap", status: "in_progress" },
        { subject: "Run the tests", status: "pending" },
      ],
      done: 1,
      current: { subject: "Split the lap", status: "in_progress" },
    })
  })

  test("a task list after a TodoWrite list takes its place", () => {
    const plan = agentPlan([
      call(1, "TodoWrite", { todos: [todo("Old", "pending")] }),
      call(2, "TaskCreate", { subject: "Add the column" }),
      call(3, "TaskCreate", { subject: "Test it" }),
      call(4, "TaskUpdate", { taskId: "2", status: "completed" }),
      call(5, "TaskUpdate", { taskId: "3", status: "in_progress" }),
    ])
    expect(plan?.items.map((item) => item.subject)).toEqual([
      "Add the column",
      "Test it",
    ])
    expect(plan?.done).toBe(1)
    expect(plan?.current?.subject).toBe("Test it")
  })
})
