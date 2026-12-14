// The bug: a pull request whose check failed, or that conflicts with its
// base, shows a green mark on the home screen, so the owner merges broken
// work. Or one whose checks still run shows green before CI ends.

import { expect, test } from "bun:test"

import { pullChecks } from "./pull-checks"

test("the check state puts a failure and a conflict before a pass, and needs GitHub's merge check for ready", () => {
  const cases = [
    // A failure wins, even when GitHub also sees a conflict.
    ["FAILURE", "CONFLICTING", "failed"],
    ["ERROR", "MERGEABLE", "failed"],
    ["SUCCESS", "CONFLICTING", "conflict"],
    ["PENDING", "CONFLICTING", "conflict"],
    ["PENDING", "MERGEABLE", "running"],
    ["EXPECTED", "UNKNOWN", "running"],
    ["SUCCESS", "MERGEABLE", "ready"],
    // A commit with no check has no rollup.
    [null, "MERGEABLE", "ready"],
    ["SUCCESS", "UNKNOWN", "unknown"],
  ] as const
  for (const [rollup, mergeable, expected] of cases) {
    expect([rollup, mergeable, pullChecks(rollup, mergeable)]).toEqual([
      rollup,
      mergeable,
      expected,
    ])
  }
})
