// The checks of an owner write to the store of an agent. The store command and
// the store routes both use them, so the two give the same answer. The limits
// are kvLimits in platform/tools/kv-limits.ts.

import { kvLimits } from "../tools/kv-limits"

import type { Json } from "@jrnxf/agents/chat/protocol"

/**
 * The part of the registry that the checks use. It is a shape, not the
 * Registry type, so the web app can import these checks without the registry.
 */
export type AgentLookup = { get(id: string): object | undefined }

/** Why a write cannot go in. The kind tells the route which status to send. */
export type StoreWriteIssue = {
  kind: "agent" | "key" | "value"
  message: string
}

/** The size of a value as the store counts it: compact JSON, in UTF-8 bytes. */
export function storeValueBytes(value: Json): number {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

export function checkStoreAgent(
  registry: AgentLookup,
  agentId: string,
): StoreWriteIssue | null {
  return registry.get(agentId) === undefined
    ? { kind: "agent", message: `No agent has the id "${agentId}".` }
    : null
}

export function checkStoreKey(key: string): StoreWriteIssue | null {
  if (key.length === 0) return { kind: "key", message: "The key is empty." }
  if (key.length > kvLimits.keyChars) {
    return {
      kind: "key",
      message: `The key is longer than ${kvLimits.keyChars} characters.`,
    }
  }
  return null
}

export function checkStoreValue(value: Json): StoreWriteIssue | null {
  return storeValueBytes(value) > kvLimits.valueBytes
    ? {
        kind: "value",
        message: `The value is larger than ${kvLimits.valueBytes} bytes.`,
      }
    : null
}

/** Parses the JSON text of a value from the command line. */
export function parseStoreValue(
  text: string,
): { value: Json } | StoreWriteIssue {
  try {
    return { value: JSON.parse(text) as Json }
  } catch {
    return { kind: "value", message: "The value is not valid JSON." }
  }
}

/** Every check of one write, in the order the owner fixes them. */
export function checkStoreWrite(
  registry: AgentLookup,
  write: { agentId: string; key: string; value: Json },
): StoreWriteIssue | null {
  return (
    checkStoreAgent(registry, write.agentId) ??
    checkStoreKey(write.key) ??
    checkStoreValue(write.value)
  )
}
