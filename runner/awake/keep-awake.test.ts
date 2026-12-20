// The tests of the keep-awake (runner issue 05). Each test gives a fake
// process starter and a fake power reader, so none waits on real time.
import { describe, expect, test } from "bun:test"

import { makeKeepAwake } from "./keep-awake"

import type { PowerSource } from "./decide"
import type { Child, Start } from "./holder"
import type { ReadPower } from "./power"

type FakeChild = Child & { argv: string[]; alive: boolean }

function fakeStart() {
  const children: FakeChild[] = []
  const start: Start = (argv) => {
    let end = () => {}
    const exited = new Promise<void>((resolve) => {
      end = resolve
    })
    const child: FakeChild = {
      argv,
      alive: true,
      exited,
      kill() {
        child.alive = false
        end()
      },
    }
    children.push(child)
    return child
  }
  return { start, children, alive: () => children.filter((c) => c.alive) }
}

function fakePower(initial: PowerSource) {
  let listener: (source: PowerSource) => void = () => {}
  const readPower: ReadPower = (onChange) => {
    listener = onChange
    onChange(initial)
    return { stop() {} }
  }
  return { readPower, change: (source: PowerSource) => listener(source) }
}

const PID = 4242

function setup(source: PowerSource) {
  const processes = fakeStart()
  const power = fakePower(source)
  const awake = makeKeepAwake({
    start: processes.start,
    readPower: power.readPower,
    pid: PID,
  })
  return { awake, processes, power }
}

describe("the keep-awake", () => {
  test("the Mac sleeps in a turn while on power", () => {
    const { awake, processes } = setup("power")
    expect(processes.alive()).toEqual([])

    awake.setTurns(1)

    expect(processes.alive().map((c) => c.argv)).toEqual([
      ["caffeinate", "-i", "-w", String(PID)],
    ])
  })

  test("the assertion stays after the last turn ends", () => {
    const { awake, processes } = setup("power")
    awake.setTurns(2)
    awake.setTurns(1)
    expect(processes.alive()).toHaveLength(1)

    awake.setTurns(0)

    expect(processes.alive()).toEqual([])
    expect(processes.children).toHaveLength(1)
  })

  test("the battery drains while a turn runs on a trip", () => {
    const { awake, processes, power } = setup("power")
    awake.setTurns(1)
    expect(processes.alive()).toHaveLength(1)

    power.change("battery")
    expect(processes.alive()).toEqual([])

    // Back on power in the same turn, it holds again.
    power.change("power")
    expect(processes.alive()).toHaveLength(1)

    // "Also on battery" holds on battery. Off never holds.
    power.change("battery")
    awake.setSetting("always")
    expect(processes.alive()).toHaveLength(1)
    awake.setSetting("off")
    expect(processes.alive()).toEqual([])
  })

  test("two turns start two caffeinate processes", () => {
    const { awake, processes } = setup("power")

    awake.setTurns(1)
    awake.setTurns(2)
    awake.setTurns(3)

    expect(processes.children).toHaveLength(1)
    expect(processes.alive()).toHaveLength(1)
  })
})

// The real caffeinate and pmset. CI runs on Linux, so this skips there.
describe.skipIf(process.platform !== "darwin")(
  "the keep-awake on macOS",
  () => {
    const listsAssertion = async (pid: number) => {
      const out = await new Response(
        Bun.spawn(["pmset", "-g", "assertions"]).stdout,
      ).text()
      return out.includes(`pid ${pid}(caffeinate)`)
    }

    test("the Mac sleeps in a turn while on power, with the real caffeinate", async () => {
      let started: (Child & { pid: number }) | null = null
      const start: Start = (argv) => {
        const child = Bun.spawn(argv, { stdio: ["ignore", "ignore", "ignore"] })
        started = child
        return child
      }
      const awake = makeKeepAwake({
        start,
        readPower: fakePower("power").readPower,
      })
      try {
        awake.setTurns(1)
        const child = started as (Child & { pid: number }) | null
        if (!child) throw new Error("the holder started no process")
        // Wait for the state: caffeinate takes a moment to make its assertion.
        let listed = false
        for (let i = 0; i < 100 && !listed; i++) {
          listed = await listsAssertion(child.pid)
          if (!listed) await Bun.sleep(20)
        }
        expect(listed).toBe(true)

        awake.setTurns(0)
        await child.exited
        expect(await listsAssertion(child.pid)).toBe(false)
      } finally {
        awake.stop()
      }
    })
  },
)
