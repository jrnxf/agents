// Bug: "an Approval needed push covers the run header while I have that run
// open on the phone". The channel must skip a push about a run in view, and
// must send it again once the page leaves or stops reporting.
import { describe, expect, test } from "bun:test"

import { approvalUrl, runUrl } from "./urls"
import { createRunWatchers, quietWhileWatched, watchTtlMs } from "./watchers"

import type { Notification, NotificationChannel } from "./channel"

function setup() {
  let clock = 1_000_000
  const sent: Notification[] = []
  const inner: NotificationChannel = {
    name: "fake",
    async send(notification) {
      sent.push(notification)
    },
  }
  const watchers = createRunWatchers(() => clock)
  const channel = quietWhileWatched(inner, watchers, () => {})
  const push = (url: string) =>
    channel.send({ title: "Approval needed: a", body: "b", url })
  return {
    watchers,
    push,
    sent,
    tick: (ms: number) => {
      clock += ms
    },
  }
}

describe("quietWhileWatched", () => {
  test("skips a push about the run in view, and sends any other", async () => {
    const { watchers, push, sent } = setup()
    watchers.report("phone", "run-1")
    await push(approvalUrl("run-1"))
    await push(runUrl("run-1"))
    await push(approvalUrl("run-2"))
    await push("/tickets")
    expect(sent.map((n) => n.url)).toEqual([approvalUrl("run-2"), "/tickets"])
  })

  test("sends again when the page leaves the run", async () => {
    const { watchers, push, sent } = setup()
    watchers.report("phone", "run-1")
    watchers.report("phone", null)
    await push(approvalUrl("run-1"))
    expect(sent).toHaveLength(1)
  })

  test("sends again when the page stops reporting", async () => {
    const { watchers, push, sent, tick } = setup()
    watchers.report("phone", "run-1")
    tick(watchTtlMs - 1)
    await push(approvalUrl("run-1"))
    expect(sent).toHaveLength(0)
    tick(1)
    await push(approvalUrl("run-1"))
    expect(sent).toHaveLength(1)
  })
})
