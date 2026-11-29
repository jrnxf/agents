// The built-in key-value store tools (spec 3, 6). Both tools use the store in
// the context of the call. The platform binds that store to the agent of the
// run, and the input has no field that names an agent.

import { z } from "zod"

import { defineTool, type StoreEntry, type ToolStore } from "../define"
import type { Json } from "../runtime/events"

// The limits of one key and one value. They live here and nowhere else.
export const kvLimits = {
  keyChars: 200,
  /** The size of the JSON text of a value, in UTF-8 bytes. */
  valueBytes: 64 * 1024,
} as const

const key = z.string().min(1).max(kvLimits.keyChars)

const value = z
  .json()
  .refine(
    (candidate) =>
      new TextEncoder().encode(JSON.stringify(candidate)).length <=
      kvLimits.valueBytes,
    { message: `The value must fit in ${kvLimits.valueBytes} bytes of JSON.` }
  )

// z.json() and Json describe the same values. The output type of zod is
// wider, so one narrow step is needed.
function asJson(candidate: unknown): Json {
  return candidate as Json
}

const get = defineTool({
  name: "kv.get",
  description:
    "Read one value from the store of this agent. The store keeps values between runs.",
  effect: "read",
  input: z.object({ key }),
  handler: async (input, { store }) => {
    const entry = await store.get(input.key)
    return entry === null
      ? { found: false, value: null, updatedAt: null }
      : {
          found: true,
          value: entry.value,
          updatedAt: entry.updatedAt.toISOString(),
        }
  },
})

const set = defineTool({
  name: "kv.set",
  description:
    "Write one value to the store of this agent. It replaces the value of the same key.",
  effect: "write",
  input: z.object({ key, value }),
  // A set is safe to repeat. After a crash, the call took effect when the
  // store holds this value now.
  reconcile: async ({ input, store }) => {
    const entry = await store.get(input.key)
    return entry !== null &&
      JSON.stringify(entry.value) === JSON.stringify(input.value)
      ? { stored: true }
      : null
  },
  handler: async (input, { store }) => {
    await store.set(input.key, asJson(input.value))
    return { stored: true }
  },
})

export const kv = { get, set }

/** A store in memory, for a stream with no database (tests). */
export function memoryStore(): ToolStore {
  const entries = new Map<string, StoreEntry>()
  return {
    async get(name) {
      return entries.get(name) ?? null
    },
    async set(name, next) {
      entries.set(name, { key: name, value: next, updatedAt: new Date() })
    },
  }
}
