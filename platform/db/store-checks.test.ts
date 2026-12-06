import { describe, expect, test } from "bun:test"

import { definePlaceholder } from "../define"
import { kvLimits } from "../tools/kv"
import {
  checkStoreKey,
  checkStoreWrite,
  parseStoreValue,
  storeValueBytes,
} from "./store-checks"

import type { Registry } from "../registry"

const placeholder = definePlaceholder({
  id: "digest",
  description: "An agent.",
  order: 1,
})
const registry: Registry = {
  list: () => [placeholder],
  agents: () => [],
  get: (id) => (id === "digest" ? placeholder : undefined),
  getAgent: () => undefined,
  source: () => undefined,
}

describe("the store write checks", () => {
  test("an unknown agent fails first", () => {
    expect(
      checkStoreWrite(registry, { agentId: "nope", key: "", value: [] }),
    ).toMatchObject({ kind: "agent" })
  })

  test("an empty key and a key over the limit fail", () => {
    expect(checkStoreKey("")?.kind).toBe("key")
    expect(checkStoreKey("k".repeat(kvLimits.keyChars))).toBeNull()
    expect(checkStoreKey("k".repeat(kvLimits.keyChars + 1))?.kind).toBe("key")
  })

  test("the size counts compact JSON in UTF-8 bytes", () => {
    expect(storeValueBytes(["a", "é"])).toBe('["a","é"]'.length + 1)
    const atLimit = "x".repeat(kvLimits.valueBytes - 2)
    expect(
      checkStoreWrite(registry, {
        agentId: "digest",
        key: "k",
        value: atLimit,
      }),
    ).toBeNull()
    expect(
      checkStoreWrite(registry, {
        agentId: "digest",
        key: "k",
        value: `${atLimit}x`,
      })?.kind,
    ).toBe("value")
  })

  test("text that is not JSON fails to parse", () => {
    expect(parseStoreValue("[1, 2]")).toEqual({ value: [1, 2] })
    expect(parseStoreValue("[not json")).toMatchObject({ kind: "value" })
  })
})
