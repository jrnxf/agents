import { describe, expect, test } from "bun:test"
import { z } from "zod"

import { defineAgent } from "./agent"
import { issueLabel, tickets, type Trigger } from "./triggers"

const trigger = issueLabel({
  label: "ready-for-builder",
  repository: "acme/shop",
})

function labeled(over: {
  label?: string
  repository?: string
  sender?: string
  state?: string
  action?: string
  parent?: string | null
  subIssues?: number
}) {
  return {
    action: over.action ?? "labeled",
    label: { name: over.label ?? "ready-for-builder" },
    issue: {
      number: 7,
      title: "Fix the cart total ",
      body: "It adds the tax two times.",
      state: over.state ?? "open",
      parent_issue_url: over.parent ?? null,
      sub_issues_summary: {
        total: over.subIssues ?? 0,
        completed: 0,
        percent_completed: 0,
      },
    },
    repository: { full_name: over.repository ?? "acme/shop" },
    sender: { login: over.sender ?? "owner" },
  }
}

function select(
  body: unknown,
  options: { event?: string; ownerLogin?: string | null } = {},
) {
  return trigger.select?.({
    event: options.event ?? "issues",
    body,
    receivedAt: new Date("2026-12-05T10:00:00Z"),
    ownerLogin: options.ownerLogin === undefined ? "owner" : options.ownerLogin,
  })
}

describe("issueLabel", () => {
  // Bug: the owner labels an issue and no run starts, or the run gets the
  // whole event as its task and cannot close the issue.
  test("the owner's label on an open lone issue of the repository gives the issue text, the issue and its group key", () => {
    expect(
      select(labeled({ label: "Ready-For-Builder", sender: "Owner" })),
    ).toEqual(
      expect.objectContaining({
        input: "Fix the cart total\n\nIt adds the tax two times.",
        groupKey: "issue:acme/shop#7",
        issue: 7,
      }),
    )
  })

  // Bug: a stranger adds the label (through an issue form, or with triage
  // access) and starts a run in the sandbox with text of their own. Or a
  // label of another repository, another label, or a closed issue starts one.
  test("every other label event starts nothing", () => {
    const cases: [string, unknown, Parameters<typeof select>[1]][] = [
      ["another login", labeled({ sender: "stranger" }), {}],
      ["no owner login set", labeled({}), { ownerLogin: null }],
      ["another repository", labeled({ repository: "acme/other" }), {}],
      ["another label", labeled({ label: "bug" }), {}],
      ["a closed issue", labeled({ state: "closed" }), {}],
      ["a removed label", labeled({ action: "unlabeled" }), {}],
      ["another event", labeled({}), { event: "pull_request" }],
      ["a body of another shape", { action: "labeled" }, {}],
    ]
    for (const [name, body, options] of cases) {
      expect([name, select(body, options)]).toEqual([name, null])
    }
  })

  // Bug: the agent also reads this label in its tickets trigger. The owner
  // labels a spec or one of its tickets, and the label starts a run here and
  // a ticket run too, so two runs do one task. And an agent with no tickets
  // trigger drops the same issues, so no run ever takes them.
  test("a spec or a ticket starts no run only when the same agent takes the tickets of the repository", () => {
    const shapes: [string, unknown][] = [
      ["a spec", labeled({ subIssues: 3 })],
      [
        "a ticket",
        labeled({ parent: "https://api.github.com/repos/acme/shop/issues/6" }),
      ],
    ]
    const agent = (triggers: Trigger[]) =>
      defineAgent({
        id: "builder",
        description: "Builds.",
        model: "haiku",
        pool: "api",
        triggers: [issueLabel({ label: "ready-for-builder" }), ...triggers],
        tools: [],
        budget: { usdPerMonth: 10, atBudget: "queue" },
        limits: { maxTurns: 40 },
        workspace: {},
        result: z.object({ sentence: z.string(), url: z.string() }),
        title: () => "Build",
        prompt: () => "Build.",
      })
    const selectOf = (built: ReturnType<typeof agent>, body: unknown) => {
      const [trigger] = built.triggers
      if (trigger?.kind !== "webhook") throw new Error("no webhook trigger")
      return trigger.select?.({
        event: "issues",
        body,
        receivedAt: new Date("2026-12-05T10:00:00Z"),
        ownerLogin: "owner",
      })
    }
    const ticketAgents: [string, ReturnType<typeof agent>][] = [
      [
        "tickets of the repository",
        agent([
          tickets({ label: "ready-for-builder", repositories: ["Acme/Shop"] }),
        ]),
      ],
      [
        "tickets of each repository",
        agent([tickets({ label: "ready-for-builder" })]),
      ],
    ]
    const runAgents: [string, ReturnType<typeof agent>][] = [
      ["no tickets trigger", agent([])],
      [
        "tickets of another repository",
        agent([
          tickets({ label: "ready-for-builder", repositories: ["acme/other"] }),
        ]),
      ],
    ]
    for (const [shape, body] of shapes) {
      for (const [name, built] of ticketAgents) {
        expect([shape, name, selectOf(built, body)]).toEqual([
          shape,
          name,
          null,
        ])
      }
      for (const [name, built] of runAgents) {
        expect([shape, name, selectOf(built, body)]).toEqual([
          shape,
          name,
          expect.objectContaining({ issue: 7, repository: "acme/shop" }),
        ])
      }
    }
  })
})
