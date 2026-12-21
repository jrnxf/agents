import { describe, expect, test } from "bun:test"

import { paletteGroups, type PaletteAction } from "./palette-view"

import type { ListThread } from "@jrnxf/agents/chat/client"

function thread(id: string, title: string, branch: string): ListThread {
  return {
    source: "runner",
    sourceKind: "runner",
    place: "mac",
    summary: {
      id,
      runner: "runner-mac",
      title,
      state: "idle",
      needsYou: false,
      place: { repository: "acme/web", branch },
      provider: "claude",
      model: "claude-opus-5-5",
      firstAt: 0,
      lastAt: 0,
      seq: 1,
      archived: false,
    },
  }
}

function groups(
  query: string,
  threads: ListThread[] = [],
  actions: PaletteAction[] = ["full-list", "needs-you"],
) {
  return paletteGroups({
    query,
    threads,
    agents: [{ id: "pr-agent", description: "Opens a pull request" }],
    needsCount: 0,
    actions: new Set(actions),
  })
}

describe("palette", () => {
  // The bug: Runs, Known issues, Schedule or Tickets left the sidebar, and
  // the palette lost its item, so the screen has no way in.
  test("a screen that left the sidebar has no way in", () => {
    const go = groups("")[0]
    expect(go?.value).toBe("Go to")
    const routes = go?.items.map((item) =>
      item.kind === "go"
        ? "to" in item.goTo
          ? item.goTo.to
          : item.goTo.action
        : item.kind,
    )
    expect(routes).toEqual([
      "full-list",
      "needs-you",
      "/agents",
      "/",
      "/machines",
      "/usage",
      "/repositories",
      "/settings",
      "/runs",
      "/known-issues",
      "/schedule",
      "/tickets",
    ])
  })

  // The bug: a word of a title finds its thread under the threads whose
  // branch or model holds the word, so the owner must scroll to it.
  test("a word of a title shows that thread first", () => {
    const byBranch = thread("a", "Fix the login form", "fix/timer")
    const byTitle = thread("b", "Split the race timer", "main")
    const found = groups("timer", [byBranch, byTitle]).find(
      (group) => group.value === "Threads",
    )
    expect(
      found?.items.map((item) =>
        item.kind === "thread" ? item.thread.summary.id : item.kind,
      ),
    ).toEqual(["b", "a"])
  })
})
