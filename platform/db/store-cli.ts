// The command that reads and writes the key-value store of an agent, for the
// owner. The Store tab of the UI does the same. Both use the checks in
// ./store-checks.ts, so they agree on what a valid write is.
//
//   bun run store list <agent>
//   bun run store get <agent> <key>
//   bun run store set <agent> <key> <json>

import { resolve } from "node:path"

import { loadConfig } from "../config"
import type { Registry } from "../registry"
import { agentFolders, loadRegistry } from "../registry"
import { createDb, type Db } from "./pool"
import { createAgentStore, listStore, setOwnerValue } from "./store"
import {
  checkStoreAgent,
  checkStoreKey,
  checkStoreValue,
  parseStoreValue,
} from "./store-checks"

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
  const agentIssue = checkStoreAgent(deps.registry, agentId)
  if (agentIssue !== null) return fail(agentIssue.message)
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
  const keyIssue = checkStoreKey(key)
  if (keyIssue !== null) return fail(keyIssue.message)

  if (command === "get" && text === undefined) {
    const entry = await store.get(key)
    if (entry === null) return fail(`The key "${key}" has no value.`)
    return { output: JSON.stringify(entry.value, null, 2), code: 0 }
  }

  if (command === "set" && text !== undefined && rest.length === 0) {
    const parsed = parseStoreValue(text)
    if (!("value" in parsed)) return fail(parsed.message)
    const valueIssue = checkStoreValue(parsed.value)
    if (valueIssue !== null) return fail(valueIssue.message)
    await setOwnerValue(deps.db, agentId, key, parsed.value)
    return { output: `Stored "${key}" for ${agentId}.`, code: 0 }
  }

  return fail(storeUsage)
}

if (import.meta.main) {
  const { databaseUrl } = loadConfig(process.env)
  const registry = await loadRegistry(
    agentFolders(resolve(import.meta.dir, "../.."))
  )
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
