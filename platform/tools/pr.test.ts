import { describe, expect, test } from "bun:test"

import type { Received } from "../define"
import { memoryStore } from "./kv"
import { createPrOpenTool, findClosingKeyword } from "./pr"

describe("the closing keyword check of pr.open", () => {
  // Bug: the model writes "fixes #12" for an unrelated issue, and the merge of
  // the pull request closes that issue (ticket loop spec 5.7).
  test("finds a keyword before an issue reference, and nothing else", () => {
    const found = [
      "Closes #12",
      "this fixes #3 for good",
      "Resolved: #7",
      "fix owner/repo#4",
      "CLOSED https://github.com/owner/repo/issues/9",
      "resolves https://github.com/owner/repo/pull/10",
      // Bug: "a pull request closes an issue that is not its own", through a
      // form that the check let pass. A test on GitHub (2026-12-04) showed
      // that each of these links the issue: GitHub reads the rendered text,
      // so a keyword before any link to an issue counts.
      "Fixes GH-12",
      "fixes gh-12",
      "Closes : #12",
      "Fixes\t#12",
      "Fixes [the bug](https://github.com/owner/repo/issues/9)",
      "Fixes [the bug][one]",
      "Fixes [two]",
      "Fixes <https://github.com/owner/repo/issues/9>",
      'Fixes <a href="https://github.com/owner/repo/issues/9">the bug</a>',
    ]
    const clean = [
      "for #12",
      "see #12",
      "hotfix #3",
      "fix the parser",
      "Close the file before the rename",
      "fixing #5",
    ]
    expect(found.map(findClosingKeyword)).toEqual([
      "Closes #12",
      "fixes #3",
      "Resolved: #7",
      "fix owner/repo#4",
      "CLOSED https://github.com/owner/repo/issues/9",
      "resolves https://github.com/owner/repo/pull/10",
      "Fixes GH-12",
      "fixes gh-12",
      "Closes : #12",
      "Fixes\t#12",
      "Fixes [",
      "Fixes [",
      "Fixes [",
      "Fixes <",
      "Fixes <",
    ])
    expect(clean.map(findClosingKeyword)).toEqual(clean.map(() => null))
  })
})

test("a repeat with a new tool id publishes the imported commit shown on the approved card", async () => {
  const base = "1".repeat(40)
  const approved: Received = {
    base,
    head: "2".repeat(40),
    baseTree: "3".repeat(40),
    headTree: "4".repeat(40),
    files: [
      {
        path: "approved.txt",
        status: "added",
        mode: "100644",
        blob: "5".repeat(40),
        added: 1,
        removed: 0,
      },
    ],
  }
  const changed = { ...approved, head: "6".repeat(40) }
  let published: Received | undefined
  let current = approved
  const kept = new Map<string, Received>()
  const context = {
    run: { id: "run" },
    agent: { id: "coder" },
    toolCall: { id: "original" },
    store: memoryStore(),
    sandbox: {
      commandSec: 60,
      exec: async () => {},
      status: async () => ({
        state: "ended" as const,
        timedOut: false,
        exitCode: 0,
        output: "",
        durationMs: 1,
      }),
      readFile: async () => new Uint8Array(),
      writeFile: async () => {},
      repository: {
        name: "example/repo",
        branch: "agent/coder/1",
        baseCommit: base,
        ticket: null,
        receive: async (id: string) => {
          kept.set(id, current)
          return current
        },
        kept: async (id: string) => kept.get(id) ?? null,
        openPullRequest: async (work: Received) => {
          published = work
          return { url: "https://github.com/example/repo/pull/1" }
        },
        findPullRequest: async () => null,
      },
    },
  }
  const tool = createPrOpenTool()
  const text = { title: "Add a file", body: "" }
  const card = await tool.approval!(text, context)
  current = changed
  await tool.handler(text, {
    ...context,
    toolCall: { id: "repeat" },
    approvedCall: { toolUseId: "original", fields: card.fields },
  })
  expect(published?.head).toBe(approved.head)
})
