// The channel between the app and the page layer of one page frame (notes
// spec 5.5 and rule 4, issue 07). A page that the agent wrote runs in the
// frame, so each message from it is checked before the app reads it:
//
// - it comes from the window of this frame, with the opaque origin "null";
// - it fits the schema of a layer message, and the schema drops each key
//   it does not know;
// - each field fits its cap.
//
// A message that fails a check is dropped. The source and the origin alone
// are not enough: the window of a frame keeps its identity when the frame
// loads another document. So the channel closes for good when the layer says
// its document leaves ("gone", on pagehide), and when the frame loads a
// second time, as the new document can delay its load for good. A pick only
// ever adds a note to the tray: no message sends one, focuses Send or fills
// the composer.

import { NOTE_LIMITS } from "@jrnxf/agents/chat/protocol"
import { z } from "zod"

/** The `source` of each message from the page layer. */
export const LAYER_SOURCE = "agents-page-layer"
/** The `source` of each message from the app to the page layer. */
export const APP_SOURCE = "agents-app"

/** The caps of the parts of a pick that the notes spec does not cap. */
export const PICK_LIMITS = {
  /** A CSS selector of one element. */
  selector: 1000,
  /** A tag name. */
  tag: 64,
} as const

const selector = z.string().min(1).max(PICK_LIMITS.selector)
const tag = z
  .string()
  .max(PICK_LIMITS.tag)
  .regex(/^[a-z][a-z0-9-]*$/)
const context = z.string().max(NOTE_LIMITS.context)
// Where the pick is in the frame, in CSS pixels of its viewport. A number
// of zod is finite.
const rect = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().min(0),
  height: z.number().min(0),
})

const textPick = z.object({
  kind: z.literal("text"),
  selector,
  tag,
  quote: z.string().min(1).max(NOTE_LIMITS.pageQuote),
  prefix: context,
  suffix: context,
  rect,
})

const elementPick = z.object({
  kind: z.literal("element"),
  selector,
  tag,
  label: z.string().max(NOTE_LIMITS.pageLabel),
  more: z.array(selector).min(1).max(NOTE_LIMITS.pageMore).optional(),
  rect,
})

const layerMessage = z.discriminatedUnion("type", [
  z.object({ source: z.literal(LAYER_SOURCE), type: z.literal("ready") }),
  z.object({
    source: z.literal(LAYER_SOURCE),
    type: z.literal("pick"),
    pick: z.discriminatedUnion("kind", [textPick, elementPick]),
  }),
  z.object({ source: z.literal(LAYER_SOURCE), type: z.literal("clear") }),
  z.object({ source: z.literal(LAYER_SOURCE), type: z.literal("gone") }),
])

/** A pick of the page layer, after its check. */
export type PagePick = z.infer<typeof textPick> | z.infer<typeof elementPick>

/** What the app reads from the layer: a pick, or null when it is gone. */
export type PickListener = (pick: PagePick | null) => void

/** What the app may send to the layer. */
export type AppMessage = { type: "pick-mode"; on: boolean } | { type: "reset" }

/** The parts of a frame element that the channel reads. */
export type FrameLike = {
  readonly contentWindow: unknown
  addEventListener(type: "load", listener: () => void): void
  removeEventListener(type: "load", listener: () => void): void
}

/** The parts of the window of the app that the channel reads. */
export type WindowLike = {
  addEventListener(
    type: "message",
    listener: (event: MessageEvent) => void,
  ): void
  removeEventListener(
    type: "message",
    listener: (event: MessageEvent) => void,
  ): void
}

export type PageChannel = {
  /** Sends a message to the layer, while the channel is open. */
  send(message: AppMessage): void
  /** Stops reading the frame. */
  close(): void
}

/**
 * Opens the channel of one frame. `onReady` runs when the layer of the
 * frame says it is ready, `onPick` for each pick that passes the checks.
 * Open it before the frame loads its document.
 */
export function openPageChannel({
  frame,
  window: host,
  onReady,
  onPick,
}: {
  frame: FrameLike
  window: WindowLike
  onReady?: () => void
  onPick: PickListener
}): PageChannel {
  let state: "waiting" | "open" | "closed" = "waiting"
  let loads = 0

  const lose = () => {
    if (state === "open") onPick(null)
    state = "closed"
  }

  const onLoad = () => {
    loads += 1
    if (loads > 1) lose()
  }

  const onMessage = (event: MessageEvent) => {
    if (state === "closed") return
    if (event.source === null || event.source !== frame.contentWindow) return
    if (event.origin !== "null") return
    const parsed = layerMessage.safeParse(event.data)
    if (!parsed.success) return
    const message = parsed.data
    if (message.type === "ready") {
      // A second "ready" is a second document in the frame.
      if (state === "open") return lose()
      state = "open"
      onReady?.()
      return
    }
    // The document of the layer leaves the frame.
    if (message.type === "gone") return lose()
    if (state !== "open") return
    onPick(message.type === "pick" ? message.pick : null)
  }

  frame.addEventListener("load", onLoad)
  host.addEventListener("message", onMessage)

  return {
    send(message) {
      if (state !== "open") return
      const target = frame.contentWindow as Window | null
      // The frame has an opaque origin, which no target origin can name.
      // The message holds no secret: a pick mode, or a reset.
      target?.postMessage({ source: APP_SOURCE, ...message }, "*")
    },
    close() {
      state = "closed"
      frame.removeEventListener("load", onLoad)
      host.removeEventListener("message", onMessage)
    },
  }
}
