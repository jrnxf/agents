// The command that reads and writes the key-value store of an agent, for the
// owner. The UI shows the store read only, so this is how a value such as the
// feed list of the daily digest gets in.
//
//   bun run store list <agent>
//   bun run store get <agent> <key>
//   bun run store set <agent> <key> <json>

import { resolve } from "node:path"

import { loadConfig } from "../config"
import type { Registry } from "../registry"
import { loadRegistry } from "../registry"
import type { Json } from "../runtime/events"
import { kvLimits } from "../tools/kv"
import { createDb, type Db } from "./pool"
import { createAgentStore, listStore } from "./store"

export const storeUsage = `Usage:
  bun run store list <agent>
  bun run store get <agent> <key>
  bun run store set <agent> <key> <json>`

/** The outcome of one command: the text to print and the exit code. */
export type StoreCommandResult = { output: string; code: 0 | 1 }

function fail(output: string): StoreCommandResult {
  return { output, code: 1 }
}

export async function runStoreCommand(
  args: readonly string[],
  deps: { db: Db; registry: Registry }
): Promise<StoreCommandResult> {
  const [command, agentId, key, text, ...rest] = args
  if (agentId === undefined) return fail(storeUsage)
  if (deps.registry.get(agentId) === undefined) {
    return fail(`No agent has the id "${agentId}".`)
  }
  const store = createAgentStore(deps.db, agentId)

  if (command === "list" && key === undefined) {
    const entries = await listStore(deps.db, agentId)
    if (entries.length === 0) return { output: "The store is empty.", code: 0 }
    const lines = entries.map(
      (entry) => `${entry.key}\t${JSON.stringify(entry.value)}`
    )
    return { output: lines.join("\n"), code: 0 }
  }

  if (key === undefined || key.length === 0) return fail(storeUsage)
  if (key.length > kvLimits.keyChars) {
    return fail(`The key is longer than ${kvLimits.keyChars} characters.`)
  }

  if (command === "get" && text === undefined) {
    const entry = await store.get(key)
    if (entry === null) return fail(`The key "${key}" has no value.`)
    return { output: JSON.stringify(entry.value, null, 2), code: 0 }
  }

  if (command === "set" && text !== undefined && rest.length === 0) {
    let value: Json
    try {
      value = JSON.parse(text) as Json
    } catch {
      return fail("The value is not valid JSON.")
    }
    if (new TextEncoder().encode(text).length > kvLimits.valueBytes) {
      return fail(`The value is larger than ${kvLimits.valueBytes} bytes.`)
    }
    await store.set(key, value)
    return { output: `Stored "${key}" for ${agentId}.`, code: 0 }
  }

  return fail(storeUsage)
}

if (import.meta.main) {
  const { databaseUrl } = loadConfig(process.env)
  const registry = await loadRegistry(resolve(import.meta.dir, "../../agents"))
  const db = createDb(databaseUrl)
  try {
    const result = await runStoreCommand(process.argv.slice(2), {
      db,
      registry,
    })
    const write = result.code === 0 ? console.log : console.error
    write(result.output)
    process.exitCode = result.code
  } finally {
    await db.close()
  }
}
