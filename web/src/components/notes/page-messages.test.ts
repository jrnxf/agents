// Notes issue 07, tests 2 and 3, and the reload rule of item 4. A page that
// the agent wrote runs in the frame, so a message that another window sent,
// a message over a cap, or a message after the frame loads again or leaves
// its document must add no note.
import { describe, expect, test } from "bun:test"

import { LAYER_SOURCE, openPageChannel, type PagePick } from "./page-messages"

const frameWindow = { name: "frame" }
const otherWindow = { name: "other" }

function setup() {
  const listeners = new Set<(event: MessageEvent) => void>()
  const host = {
    addEventListener: (_: "message", listener: (event: MessageEvent) => void) =>
      listeners.add(listener),
    removeEventListener: (
      _: "message",
      listener: (event: MessageEvent) => void,
    ) => listeners.delete(listener),
  }
  const frame = Object.assign(new EventTarget(), {
    contentWindow: frameWindow,
  })
  const picks: (PagePick | null)[] = []
  const channel = openPageChannel({
    frame,
    window: host,
    onPick: (pick) => picks.push(pick),
  })
  // Bun's MessageEvent takes only a MessagePort as its source, so the test
  // passes the fields that the channel reads.
  const post = (
    data: unknown,
    source: object = frameWindow,
    origin = "null",
  ) => {
    const event = { data, origin, source } as unknown as MessageEvent
    for (const listener of listeners) listener(event)
  }
  return { frame, picks, channel, post }
}

const rect = { x: 10, y: 20, width: 30, height: 16 }
const textPick = {
  source: LAYER_SOURCE,
  type: "pick",
  pick: {
    kind: "text",
    selector: "#total",
    tag: "p",
    quote: "the total",
    prefix: "Here is ",
    suffix: " of May",
    rect,
  },
}
const ready = { source: LAYER_SOURCE, type: "ready" }

describe("the page channel", () => {
  test("a pick of the frame passes, with unknown keys dropped", () => {
    const { picks, post } = setup()
    post(ready)
    post({ ...textPick, send: true, pick: { ...textPick.pick, html: "<b>" } })
    expect(picks).toEqual([textPick.pick as PagePick])
  })

  test("a pick message from another window adds a note", () => {
    const { picks, post } = setup()
    post(ready)
    post(textPick, otherWindow)
    post(textPick, frameWindow, "https://example.com")
    expect(picks).toEqual([])
  })

  test("a pick message over its caps adds a note", () => {
    const { picks, post } = setup()
    post(ready)
    const over = (pick: object) => post({ ...textPick, pick })
    over({ ...textPick.pick, quote: "x".repeat(501) })
    over({ ...textPick.pick, prefix: "x".repeat(33) })
    over({ ...textPick.pick, selector: "x".repeat(1001) })
    over({ ...textPick.pick, tag: "P onload" })
    over({ ...textPick.pick, rect: { ...rect, x: "10" } })
    over({
      kind: "element",
      selector: "#a",
      tag: "div",
      label: "x".repeat(121),
      rect,
    })
    over({
      kind: "element",
      selector: "#a",
      tag: "div",
      label: "",
      more: Array.from({ length: 51 }, (_, index) => `#m${index}`),
      rect,
    })
    post({ source: LAYER_SOURCE, type: "send", text: "hi" })
    post({ ...textPick, source: "test" })
    post("pick")
    expect(picks).toEqual([])
  })

  test("a pick before the frame is ready adds no note", () => {
    const { picks, post } = setup()
    post(textPick)
    expect(picks).toEqual([])
  })

  test("a frame that loads a second time loses the channel", () => {
    const first = setup()
    first.post(ready)
    first.frame.dispatchEvent(new Event("load"))
    first.frame.dispatchEvent(new Event("load"))
    // No new "ready": the second load alone closes the channel.
    first.post(textPick)
    // The loss clears the pick that the app shows, and nothing comes after.
    expect(first.picks).toEqual([null])

    // A second "ready" is a second document too.
    const second = setup()
    second.post(ready)
    second.post(textPick)
    second.post(ready)
    second.post(ready)
    second.post(textPick)
    expect(second.picks).toEqual([textPick.pick as PagePick, null])
  })

  // A link or a meta refresh moves the frame to a new document, which can
  // delay its load for good. The layer says "gone" on pagehide.
  test("a frame that leaves its document keeps the channel", () => {
    const { picks, post } = setup()
    post(ready)
    post(textPick)
    post({ source: LAYER_SOURCE, type: "gone" })
    // The new document of the frame, before any load.
    post(textPick)
    post(ready)
    post(textPick)
    expect(picks).toEqual([textPick.pick as PagePick, null])
  })
})
