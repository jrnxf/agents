// The watch of the power source must see each change that pmset prints.
import { describe, expect, test } from "bun:test"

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

test("a stopped runner leaves pmset running", () => {
  let killed = false
  const child: StreamChild = {
    stdout: new ReadableStream<Uint8Array>(),
    exited: new Promise(() => {}),
    kill() {
      killed = true
    },
  }
  const watch = pmsetPower(() => child)(() => {})
  watch.stop()

  expect(killed).toBe(true)
})

// The real pmset. CI runs on Linux, so this skips there.
describe.skipIf(process.platform !== "darwin")("the watch on macOS", () => {
  const childrenOf = async (pid: number) => {
    const out = await new Response(
      Bun.spawn(["pgrep", "-P", String(pid)]).stdout,
    ).text()
    return out.split("\n").filter(Boolean).map(Number)
  }
  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  test("pmset dies and the watch misses every later change of source", async () => {
    // The wrapper sh of the watch is a child of this test process.
    const wrapperOf = async () => {
      const out = await new Response(
        Bun.spawn(["ps", "-eo", "pid,ppid,args"]).stdout,
      ).text()
      const line = out
        .split("\n")
        .map((row) => row.trim().split(/\s+/))
        .find(
          (cols) =>
            Number(cols[1]) === process.pid &&
            cols.slice(2).join(" ").includes("pmset -g pslog"),
        )
      return line ? Number(line[0]) : null
    }
    const watch = pmsetPower()(() => {})
    try {
      let first: number | null = null
      for (let i = 0; i < 100 && first === null; i++) {
        first = await wrapperOf()
        if (first === null) await Bun.sleep(20)
      }
      if (first === null) throw new Error("the watch started no wrapper")
      const [pmset] = await childrenOf(first)
      if (pmset === undefined) throw new Error("the wrapper started no pmset")

      process.kill(pmset, "SIGKILL")
      // Wait for the state: the watch starts a new wrapper after its restart wait.
      let next: number | null = first
      for (let i = 0; i < 150 && (next === null || next === first); i++) {
        await Bun.sleep(20)
        next = await wrapperOf()
      }
      expect(next).not.toBeNull()
      expect(next).not.toBe(first)
    } finally {
      watch.stop()
    }
  }, 10_000)

  test("a runner that crashes leaves pmset running", async () => {
    const power = `${import.meta.dir}/power.ts`
    const runner = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { pmsetPower } = await import(${JSON.stringify(power)}); pmsetPower()(() => console.log("source")); await new Promise(() => {})`,
      ],
      { stdout: "pipe", stderr: "ignore" },
    )
    try {
      // Wait for the first reading, so pmset runs.
      const reader = runner.stdout.getReader()
      await reader.read()
      const [wrapper] = await childrenOf(runner.pid)
      if (wrapper === undefined) throw new Error("the watch started no process")
      const [pmset] = await childrenOf(wrapper)
      if (pmset === undefined) throw new Error("the wrapper started no pmset")

      runner.kill("SIGKILL")
      await runner.exited
      // Wait for the state: the wrapper ends pmset a moment after the crash.
      let alive = true
      for (let i = 0; i < 100 && alive; i++) {
        alive = isAlive(pmset)
        if (alive) await Bun.sleep(20)
      }
      expect(alive).toBe(false)
    } finally {
      runner.kill("SIGKILL")
    }
  })
})
