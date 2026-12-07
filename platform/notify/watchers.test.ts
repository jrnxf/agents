// Bug: "a page that left the run, or stopped reporting, still holds back the
// push of that run". The device-level skip itself is proved in
// web-push.test.ts.
import { describe, expect, test } from "bun:test"

import { createRunWatchers, watchTtlMs } from "./watchers"

function setup() {
  let clock = 1_000_000
  return {
    watchers: createRunWatchers(() => clock),
    tick: (ms: number) => {
      clock += ms
    },
  }
}

describe("createRunWatchers", () => {
  test("a report holds for its time, then runs out", () => {
    const { watchers, tick } = setup()
    watchers.report({ endpoint: "phone", runId: "r", seq: 1, page: "p" })
    tick(watchTtlMs - 1)
    expect(watchers.watched("phone", "r")).toBe(true)
    tick(1)
    expect(watchers.watched("phone", "r")).toBe(false)
  })

  test("an older report that arrives late does not undo a newer one", () => {
    const { watchers } = setup()
    watchers.report({ endpoint: "phone", runId: null, seq: 2, page: "p" })
    watchers.report({ endpoint: "phone", runId: "r", seq: 1, page: "p" })
    expect(watchers.watched("phone", "r")).toBe(false)
    // A new page load counts from 1 again.
    watchers.report({ endpoint: "phone", runId: "r", seq: 1, page: "q" })
    expect(watchers.watched("phone", "r")).toBe(true)
  })
})
