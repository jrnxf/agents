import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

// The service worker is a plain script. The test runs it against a fake
// `self` and taps a notification.
const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8")

type Calls = string[]

type FakeWindow = {
  name: string
  navigate: (href: string) => Promise<FakeWindow | null>
  focus: () => Promise<FakeWindow>
}

/** `how` tells what navigate does: a window, null, or a rejection. */
function windowOf(
  name: string,
  how: "moves" | "null" | "rejects",
  calls: Calls
): FakeWindow {
  const win: FakeWindow = {
    name,
    navigate: async () => {
      calls.push(`navigate ${name}`)
      if (how === "rejects") throw new TypeError("not controlled")
      return how === "null" ? null : win
    },
    focus: async () => {
      calls.push(`focus ${name}`)
      return win
    },
  }
  return win
}

async function tap(windows: FakeWindow[], calls: Calls) {
  const listeners = new Map<string, (event: unknown) => void>()
  const self = {
    location: { origin: "https://app.example.com" },
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    clients: {
      matchAll: async () => windows,
      openWindow: async () => {
        calls.push("open")
        return null
      },
    },
  }
  new Function("self", "URL", source)(self, URL)
  let done: Promise<unknown> = Promise.resolve()
  listeners.get("notificationclick")?.({
    notification: { close: () => {}, data: { url: "/runs/1" } },
    waitUntil: (promise: Promise<unknown>) => (done = promise),
  })
  await done
}

describe("a tap on a notification", () => {
  test("a navigate that gives null went through: stop and focus the window", async () => {
    const calls: Calls = []
    await tap(
      [windowOf("a", "null", calls), windowOf("b", "moves", calls)],
      calls
    )
    expect(calls).toEqual(["navigate a", "focus a"])
  })

  test("a navigate that gives a window focuses that window", async () => {
    const calls: Calls = []
    await tap([windowOf("a", "moves", calls)], calls)
    expect(calls).toEqual(["navigate a", "focus a"])
  })

  test("a window that rejects counts as a failure: the next one is tried", async () => {
    const calls: Calls = []
    await tap(
      [windowOf("a", "rejects", calls), windowOf("b", "moves", calls)],
      calls
    )
    expect(calls).toEqual(["navigate a", "navigate b", "focus b"])
  })

  test("when every window rejects, a new window opens", async () => {
    const calls: Calls = []
    await tap([windowOf("a", "rejects", calls)], calls)
    expect(calls).toEqual(["navigate a", "open"])
  })
})
