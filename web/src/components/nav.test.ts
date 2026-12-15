import { describe, expect, test } from "bun:test"

import { viewOfPath } from "@/components/nav"

// The bug: a run link opens with the dashboard panel, so the open thread is
// not in the sidebar. And the settings page swaps the view the owner was in.
describe("viewOfPath", () => {
  test.each([
    ["/runs/0b6d", "dashboard", "threads"],
    ["/threads/0b6d", "dashboard", "threads"],
    ["/runs", "threads", "dashboard"],
    ["/agents/echo", "threads", "dashboard"],
    ["/settings", "threads", "threads"],
    ["/settings", "dashboard", "dashboard"],
  ] as const)("%s after %s shows %s", (path, before, view) => {
    expect(viewOfPath(path, before)).toBe(view)
  })
})
