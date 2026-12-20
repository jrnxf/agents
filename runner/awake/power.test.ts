// The watch of the power source must see each change that pmset prints.
import { expect, test } from "bun:test"

import { pmsetPower, type StreamChild } from "./power"

import type { PowerSource } from "./decide"

test("the battery drains while a turn runs on a trip: the watch misses a change of source", async () => {
  let push: (text: string) => void = () => {}
  const stdout = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder()
      push = (text) => controller.enqueue(encoder.encode(text))
    },
  })
  const child: StreamChild = {
    stdout,
    exited: new Promise(() => {}),
    kill() {},
  }
  const seen: PowerSource[] = []
  let notify = () => {}
  const watch = pmsetPower(() => child)((source) => {
    seen.push(source)
    notify()
  })
  const next = () =>
    new Promise<void>((resolve) => {
      notify = resolve
    })

  let wait = next()
  push("pmset is in logging mode now. Hit ctrl-c to exit.\n")
  push(
    "2026-12-20 09:38:35 +0000 IOPSNotificationCreateRunLoopSource\nNow drawing from 'AC Power'\n",
  )
  await wait
  wait = next()
  // A pipe can cut a line in two chunks.
  push(
    "2026-12-20 10:02:11 +0000 IOPSNotificationCreateRunLoopSource\nNow drawing from 'Batt",
  )
  push("ery Power'\n -InternalBattery-0 (id=1)\t99%; discharging\n")
  await wait
  watch.stop()

  expect(seen).toEqual(["power", "battery"])
})
