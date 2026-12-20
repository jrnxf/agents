// The frames of the line of a runner to the hub (thread protocol spec 5.7).
// A frame is a plain JSON value, so these schemas hold over any transport:
// a WebSocket or HTTP (question 7.1). New messages: their types come from
// these schemas. Each object schema is loose, so a side keeps the fields
// that it does not know (rule 7). The rules of the copy are in `copy.ts`.
import { z } from "zod"

import { commandSchema, receiptSchema } from "./commands"
import { deltaEventSchema, openStateSchema, sessionInfoSchema } from "./schema"
import { entrySchema, logIdSchema, threadSummarySchema } from "./thread"

/** The most entries in one `entries` frame. */
export const MAX_BATCH_ENTRIES = 500

/** The most bytes of one `entries` frame, as UTF-8 JSON. */
export const MAX_BATCH_BYTES = 1_000_000

const version = z.number().int().positive()
const thread = z.uuid()
const seq = z.number().int().nonnegative()

// --- Runner to hub ----------------------------------------------------------

/** The first frame of the runner on a line. */
export const lineHelloSchema = z.looseObject({
  type: z.literal("hello"),
  /** The protocol version of the runner. */
  version,
  /** The id of the runner. */
  runner: z.string().min(1),
  /** The name of the runner, for the owner. */
  name: z.string(),
})
export type LineHello = z.infer<typeof lineHelloSchema>

/** One thread of the runner, as the `index` frame gives it. */
export const indexThreadSchema = z
  .looseObject({
    thread,
    /** The id of the log of the thread. */
    log: logIdSchema,
    /** The last `seq` of the log, or 0 for a log with no entry. */
    seq,
    /** The summary of the thread (spec 5.8). */
    summary: threadSummarySchema,
  })
  // The summary repeats the id and the last `seq`. Two values that differ
  // would give two readers two answers, so the frame refuses them.
  .refine((item) => item.summary.id === item.thread, {
    message: "The summary names another thread.",
    path: ["summary", "id"],
  })
  .refine((item) => item.summary.seq === item.seq, {
    message: "The summary gives another seq.",
    path: ["summary", "seq"],
  })
export type IndexThread = z.infer<typeof indexThreadSchema>

/** Each thread of the runner. The runner sends it after each `welcome`. */
export const lineIndexSchema = z.looseObject({
  type: z.literal("index"),
  threads: z.array(indexThreadSchema),
})
export type LineIndex = z.infer<typeof lineIndexSchema>

/**
 * The entries of one log after a `seq`, in order. At most
 * `MAX_BATCH_ENTRIES` entries and `MAX_BATCH_BYTES` bytes.
 */
export const lineEntriesSchema = z.looseObject({
  type: z.literal("entries"),
  thread,
  log: logIdSchema,
  entries: z.array(entrySchema).max(MAX_BATCH_ENTRIES),
})
export type LineEntries = z.infer<typeof lineEntriesSchema>

/** The state of a thread, with the `seq` of the log that it belongs to. */
export const lineStateSchema = z.looseObject({
  type: z.literal("state"),
  thread,
  seq,
  /** The state as the runner keeps it: without the fields of the hub. */
  state: sessionInfoSchema,
})
export type LineState = z.infer<typeof lineStateSchema>

/** A live delta of a thread that an app watches. It has no entry. */
export const lineDeltaSchema = z.looseObject({
  type: z.literal("delta"),
  thread,
  /** The turn of the delta. */
  turn: z.string().optional(),
  event: deltaEventSchema,
})
export type LineDelta = z.infer<typeof lineDeltaSchema>

/** What is open in a watched thread, for an app that joins in a turn. */
export const lineSnapshotSchema = z.looseObject({
  type: z.literal("snapshot"),
  thread,
  turn: z.string().optional(),
  open: openStateSchema,
})
export type LineSnapshot = z.infer<typeof lineSnapshotSchema>

/** The receipt of a command that came down the line. */
export const lineReceiptSchema = z.looseObject({
  type: z.literal("receipt"),
  thread,
  receipt: receiptSchema,
})
export type LineReceipt = z.infer<typeof lineReceiptSchema>

/** The owner deleted this thread. */
export const lineGoneSchema = z.looseObject({
  type: z.literal("gone"),
  thread,
})
export type LineGone = z.infer<typeof lineGoneSchema>

// --- Hub to runner ----------------------------------------------------------

/** The answer of the hub to `hello`. */
export const lineWelcomeSchema = z.looseObject({
  type: z.literal("welcome"),
  /** The protocol version of the line. */
  version,
})
export type LineWelcome = z.infer<typeof lineWelcomeSchema>

/** The hub asks for the entries of a thread after the `seq` it holds. */
export const lineWantSchema = z.looseObject({
  type: z.literal("want"),
  thread,
  /** The last `seq` of the copy, or 0 for a copy with no entry. */
  seq,
})
export type LineWant = z.infer<typeof lineWantSchema>

/** The copy holds this thread through this `seq`. */
export const lineAckSchema = z.looseObject({
  type: z.literal("ack"),
  thread,
  log: logIdSchema,
  seq,
})
export type LineAck = z.infer<typeof lineAckSchema>

/** An app watches this thread now, or no app does. */
export const lineWatchSchema = z.looseObject({
  type: z.literal("watch"),
  thread,
  watched: z.boolean(),
})
export type LineWatch = z.infer<typeof lineWatchSchema>

/** A command from the mailbox. */
export const lineCommandSchema = z.looseObject({
  type: z.literal("command"),
  command: commandSchema,
})
export type LineCommand = z.infer<typeof lineCommandSchema>

// --- Both -------------------------------------------------------------------

/** Is the line alive? The other side answers with `pong`. */
export const linePingSchema = z.looseObject({ type: z.literal("ping") })
export type LinePing = z.infer<typeof linePingSchema>

export const linePongSchema = z.looseObject({ type: z.literal("pong") })
export type LinePong = z.infer<typeof linePongSchema>

// --- The frames of each side ------------------------------------------------

/** A frame that the runner sends. The hub checks it with this schema. */
export const runnerFrameSchema = z.discriminatedUnion("type", [
  lineHelloSchema,
  lineIndexSchema,
  lineEntriesSchema,
  lineStateSchema,
  lineDeltaSchema,
  lineSnapshotSchema,
  lineReceiptSchema,
  lineGoneSchema,
  linePingSchema,
  linePongSchema,
])
export type RunnerFrame = z.infer<typeof runnerFrameSchema>

/** A frame that the hub sends. The runner checks it with this schema. */
export const hubFrameSchema = z.discriminatedUnion("type", [
  lineWelcomeSchema,
  lineWantSchema,
  lineAckSchema,
  lineWatchSchema,
  lineCommandSchema,
  linePingSchema,
  linePongSchema,
])
export type HubFrame = z.infer<typeof hubFrameSchema>

/** The size of a frame in bytes, as UTF-8 JSON. */
export function frameBytes(frame: unknown): number {
  return new TextEncoder().encode(JSON.stringify(frame)).byteLength
}
