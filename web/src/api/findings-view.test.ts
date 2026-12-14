import { expect, test } from "bun:test"

import { findingGroups, NO_REPOSITORY } from "./findings-view"

import type { ApiFinding } from "@platform/http/api-types"

const now = Date.parse("2026-12-14T12:00:00Z")
const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString()

function finding(over: Partial<ApiFinding> & { id: string }): ApiFinding {
  return {
    kind: "flake",
    repository: "acme/app",
    signature: over.id,
    title: over.id,
    state: "open",
    count: 1,
    firstSeenAt: hoursAgo(48),
    lastSeenAt: hoursAgo(1),
    stateChangedAt: hoursAgo(48),
    stateNote: null,
    link: null,
    reopenedCount: 0,
    offer: null,
    ...over,
  }
}

const list = [
  finding({ id: "fixed-new", state: "fixed", lastSeenAt: hoursAgo(0.5) }),
  finding({ id: "known-old", state: "known", lastSeenAt: hoursAgo(30) }),
  finding({ id: "open-old", lastSeenAt: hoursAgo(20) }),
  finding({ id: "known-new", state: "known", lastSeenAt: hoursAgo(2) }),
  finding({ id: "open-new", kind: "dependency", lastSeenAt: hoursAgo(3) }),
  finding({ id: "open-none", repository: null, lastSeenAt: hoursAgo(10) }),
]

const shown = (groups: ReturnType<typeof findingGroups>) =>
  groups.map((group) => [group.state, group.rows.map((row) => row.id)])

// The bug: a fixed or known finding that was seen last sits above an open
// one, so the owner reads what needs work last.
test("open comes first, then known, then fixed, each newest first", () => {
  const all = { view: "all", kind: null, repository: null } as const
  expect(shown(findingGroups(list, all, now))).toEqual([
    ["open", ["open-new", "open-none", "open-old"]],
    ["known", ["known-new", "known-old"]],
    ["fixed", ["fixed-new"]],
  ])
})

// The bugs: the default view shows fixed findings, and a filter of no
// repository shows all of them.
test("the default view hides fixed, and the filters narrow by kind and repository", () => {
  const active = { view: "active", kind: null, repository: null } as const
  expect(shown(findingGroups(list, active, now))).toEqual([
    ["open", ["open-new", "open-none", "open-old"]],
    ["known", ["known-new", "known-old"]],
  ])
  expect(
    shown(findingGroups(list, { ...active, repository: NO_REPOSITORY }, now)),
  ).toEqual([["open", ["open-none"]]])
  expect(
    shown(
      findingGroups(
        list,
        { view: "open", kind: "flake", repository: "acme/app" },
        now,
      ),
    ),
  ).toEqual([["open", ["open-old"]]])
})
