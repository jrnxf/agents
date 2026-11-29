import { describe, expect, test } from "bun:test"

import { definePlaceholder } from "../define"
import type { Registry } from "../registry"
import { kvLimits } from "../tools/kv"
import {
  checkStoreKey,
  checkStoreWrite,
  parseStoreValue,
  storeValueBytes,
} from "./store-checks"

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
  test("a known agent, a short key and a small value pass", () => {
    expect(
      checkStoreWrite(registry, { agentId: "digest", key: "feeds", value: [] })
    ).toBeNull()
  })

  test("an unknown agent fails first", () => {
    expect(
      checkStoreWrite(registry, { agentId: "nope", key: "", value: [] })
    ).toEqual({ kind: "agent", message: 'No agent has the id "nope".' })
  })

  test("an empty key and a key over the limit fail", () => {
    expect(checkStoreKey("")?.message).toBe("The key is empty.")
    expect(checkStoreKey("k".repeat(kvLimits.keyChars))).toBeNull()
    expect(checkStoreKey("k".repeat(kvLimits.keyChars + 1))).toEqual({
      kind: "key",
      message: "The key is longer than 200 characters.",
    })
  })

  test("the size counts compact JSON in UTF-8 bytes", () => {
    expect(storeValueBytes(["a", "é"])).toBe('["a","é"]'.length + 1)
    const atLimit = "x".repeat(kvLimits.valueBytes - 2)
    expect(
      checkStoreWrite(registry, { agentId: "digest", key: "k", value: atLimit })
    ).toBeNull()
    expect(
      checkStoreWrite(registry, {
        agentId: "digest",
        key: "k",
        value: `${atLimit}x`,
      })
    ).toEqual({
      kind: "value",
      message: "The value is larger than 65536 bytes.",
    })
  })

  test("text that is not JSON fails to parse", () => {
    expect(parseStoreValue("[1, 2]")).toEqual({ value: [1, 2] })
    expect(parseStoreValue("[not json")).toEqual({
      kind: "value",
      message: "The value is not valid JSON.",
    })
  })
})
