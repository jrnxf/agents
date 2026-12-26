import { expect, test } from "bun:test"
import { z } from "zod"

import { commandSchema } from "./commands"
import {
  lineDeltaSchema,
  lineEntriesSchema,
  lineGoneSchema,
  lineHelloSchema,
  lineIndexSchema,
  linePingSchema,
  linePongSchema,
  lineReceiptSchema,
  lineSnapshotSchema,
  lineStateSchema,
  readFrame,
} from "./line"
import {
  checkEvent,
  deviceFromSchema,
  messageFromSchema,
  threadFromSchema,
  watchFromSchema,
} from "./schema"
import { isThreadFrom, isWatchFrom } from "./session"

// Bug: a reader of today fails on a field or a frame that a newer side
// sends, so the hub closes the line with 4400, or a message from the phone
// is lost on an older Mac (protocol rule 7, hub copy spec 5.4 and 5.13).
test("a reader of today fails on a frame or a field that a newer side sends", () => {
  // The frames of a runner that a hub knew before the `machine` frame.
  const today = z.discriminatedUnion("type", [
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
  const hello = {
    type: "hello",
    version: 2,
    versions: { min: 1, max: 2 },
    runner: "mac-1",
    name: "Studio Mac",
  } as const
  const machine = {
    type: "machine",
    turns: 1,
    cpu: 0.25,
    memory: { used: 8_000_000_000, total: 16_000_000_000 },
    disk: { free: 100_000_000_000 },
  } as const
  expect(readFrame(today, hello)).toEqual({ kind: "frame", frame: hello })
  expect(readFrame(today, machine)).toEqual({
    kind: "unknown",
    type: "machine",
  })
  // A known type that fails its schema still closes the line.
  expect(readFrame(today, { type: "hello", version: 2 })).toMatchObject({
    kind: "invalid",
  })
  expect(readFrame(today, { version: 2 })).toMatchObject({ kind: "invalid" })

  // A device message: the command and the event keep it, and the checks of
  // today, which know only the thread and the watch, do not take it for one.
  const from = {
    kind: "device",
    device: "0b6a1c2e-3d4f-4a5b-8c6d-7e8f9a0b1c2d",
    name: "iPhone",
    client: "phone-app",
  } as const
  const command = {
    id: "1c7b2d3f-4e5a-4b6c-9d7e-8f9a0b1c2d3e",
    thread: "5b0c3e9a-1f2d-4c6b-8a7e-9d0f1e2a3b4c",
    type: "message.send",
    draft: { id: "draft-1", text: "Ship it" },
    how: "auto",
    from,
  } as const
  expect(commandSchema.parse(command)).toStrictEqual(command)
  expect(
    checkEvent({ type: "user.message", text: "Ship it", from }).status,
  ).toBe("known")
  expect(isThreadFrom(from)).toBe(false)
  expect(isWatchFrom(from)).toBe(false)
})

// Bug: a hub of the version before the `automation` kind fails on the message
// of an automation, or keeps the message with no sender, so it reads as the
// owner's (protocol rule 7, automations spec 5.4).
test("an older hub drops the sender of an automation message", () => {
  const from = {
    kind: "automation",
    automation: "0b6a1c2e-3d4f-4a5b-8c6d-7e8f9a0b1c2d",
    name: "Morning triage",
    run: "5b0c3e9a-1f2d-4c6b-8a7e-9d0f1e2a3b4c",
  } as const
  // The `from` of that hub: three known kinds, and any other kind.
  const older = z.union([
    threadFromSchema,
    watchFromSchema,
    deviceFromSchema,
    z.looseObject({
      kind: z
        .string()
        .refine((kind) => !["thread", "watch", "device"].includes(kind)),
    }),
  ])

  expect(older.parse(messageFromSchema.parse(from))).toStrictEqual(from)
  // A reader that knows the kind refuses one with no name to show.
  expect(
    messageFromSchema.safeParse({ ...from, name: undefined }).success,
  ).toBe(false)
})
