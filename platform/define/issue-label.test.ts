import { describe, expect, test } from "bun:test"

import { issueLabel } from "./triggers"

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
}) {
  return {
    action: over.action ?? "labeled",
    label: { name: over.label ?? "ready-for-builder" },
    issue: {
      number: 7,
      title: "Fix the cart total ",
      body: "It adds the tax two times.",
      state: over.state ?? "open",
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
  test("the owner's label on an open issue of the repository gives the issue text, the issue and its group key", () => {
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
})
