import { describe, expect, test } from "bun:test"

import {
  paletteGroups,
  type PaletteAction,
  type PaletteLogSearch,
} from "./palette-view"

import type { ListThread } from "@jrnxf/agents/chat/client"

const DAY = 86_400_000

function thread(
  id: string,
  title: string,
  branch: string,
  more: Partial<ListThread["summary"]> = {},
): ListThread {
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
      ...more,
    },
  }
}

function groups(
  query: string,
  threads: ListThread[] = [],
  actions: PaletteAction[] = ["full-list", "needs-you"],
  logSearch?: PaletteLogSearch,
) {
  return paletteGroups({
    query,
    threads,
    agents: [{ id: "pr-agent", description: "Opens a pull request" }],
    needsCount: 0,
    actions: new Set(actions),
    now: 2 * DAY,
    ...(logSearch === undefined ? {} : { logSearch }),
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

  // The bug: the palette read the list, which drops ended threads, so an
  // ended thread had no way in (spec 5.9 state table). Archived ones stay
  // out: the Archived view lists them.
  test("an ended thread shows with its age, an archived one does not", () => {
    const ended = thread("e", "Old fix", "main", {
      state: "ended",
      stateSince: 0,
    })
    const archived = thread("a", "Gone fix", "main", { archived: true })
    const found = groups("fix", [ended, archived]).find(
      (group) => group.value === "Threads",
    )
    expect(found?.items.map((item) => [item.label, item.hint])).toEqual([
      ["Old fix", "Ended 2d"],
    ])
  })

  test("the text hits come after the summary hits, once for each thread, from a little before the match", () => {
    const byTitle = thread("t", "Rebase the agent branch", "main")
    const byText = thread("x", "Fix the login form", "fix/login")
    const hit = (id: string, seq: number, snippet: string) => ({
      source: "runner",
      thread: id,
      seq,
      snippet,
    })
    const found = groups("agent", [byTitle, byText], [], {
      state: "done",
      search: {
        hits: [
          hit("t", 4, "Rebase the agent branch"),
          hit(
            "x",
            9,
            "We spoke of many things first, and then of the agent that sends mail.",
          ),
          // A thread that the list does not hold: no title to show.
          hit("gone", 2, "an agent of a thread that the list lacks"),
        ],
        more: true,
      },
    })
    expect(found.map((group) => group.value)).toEqual([
      "Go to",
      "Threads",
      "Messages",
      "Agents",
    ])
    const messages = found.find((group) => group.value === "Messages")
    expect(
      messages?.items.map((item) =>
        item.kind === "hit"
          ? [item.thread.summary.id, item.seq, item.label]
          : [],
      ),
    ).toEqual([["x", 9, "…first, and then of the agent that sends mail."]])
    expect(messages?.refine).toBe(true)
  })
})
