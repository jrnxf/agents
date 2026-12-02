import { existsSync } from "node:fs"
import { readFile, readdir } from "node:fs/promises"
import { basename, join, resolve } from "node:path"

import type { Agent, AgentEntry, Placeholder } from "@/platform/define"

export type Registry = {
  // Real agents first (by id), then placeholders by `order`, so the build
  // order of spec 2 shows up in the Console.
  list(): readonly AgentEntry[]
  agents(): readonly Agent[]
  get(id: string): AgentEntry | undefined
  getAgent(id: string): Agent | undefined
  // The definition file of an entry as it was loaded: its path under the
  // name of the agents folder, and its text.
  source(id: string): AgentSource | undefined
}

export type AgentSource = { path: string; text: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

// The definers freeze and tag their results. This check guards against a
// file that exports some other value as its default.
function isAgentEntry(value: unknown): value is AgentEntry {
  if (!isRecord(value)) return false
  if (typeof value.id !== "string" || typeof value.description !== "string") {
    return false
  }
  if (value.kind === "placeholder") return typeof value.order === "number"
  if (value.kind === "agent") {
    return (
      Array.isArray(value.triggers) &&
      Array.isArray(value.tools) &&
      isRecord(value.policy) &&
      typeof value.prompt === "function"
    )
  }
  return false
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The folder of the private agents, next to `agents/`. This repository
 * ignores it. A host fills it from a private repository at each deploy, so
 * an agent with personal details never enters this repository.
 */
export const privateAgentsFolder = "private-agents"

/**
 * The agent folders of an app checkout: `agents/`, and `private-agents/`
 * when it exists.
 */
export function agentFolders(appRoot: string): string[] {
  const folders = [join(appRoot, "agents")]
  const extra = join(appRoot, privateAgentsFolder)
  if (existsSync(extra)) folders.push(extra)
  return folders
}

async function agentFiles(folder: string): Promise<string[]> {
  try {
    const dirents = await readdir(folder, { withFileTypes: true })
    return dirents
      .filter(
        (entry) =>
          entry.isFile() &&
          entry.name.endsWith(".ts") &&
          !entry.name.endsWith(".d.ts") &&
          !entry.name.endsWith(".test.ts") &&
          // The prompt text of an agent, such as digest-prompt.ts. It is not
          // an agent, so it has no default export.
          !entry.name.endsWith("-prompt.ts")
      )
      .map((entry) => entry.name)
      .sort()
  } catch (error) {
    throw new Error(
      `Agent folder "${basename(folder)}" cannot be read: ${describeError(error)}`,
      { cause: error }
    )
  }
}

/**
 * Loads the top-level agent files of each folder. An id must be unique
 * across all the folders.
 */
export async function loadRegistry(
  folders: string | readonly string[]
): Promise<Registry> {
  const entries = new Map<
    string,
    { entry: AgentEntry; file: string; source: AgentSource }
  >()
  for (const folder of typeof folders === "string" ? [folders] : folders) {
    const root = resolve(folder)
    for (const name of await agentFiles(root)) {
      // The file under the name of its folder, such as agents/echo.ts. It
      // tells two folders apart, and it never shows an absolute path.
      const file = join(basename(root), name)
      const path = join(root, name)
      let module: unknown
      try {
        module = await import(path)
      } catch (error) {
        throw new Error(
          `Agent file ${file} failed to load: ${describeError(error)}`,
          { cause: error }
        )
      }
      const value = isRecord(module) ? module.default : undefined
      if (value === undefined) {
        throw new Error(`Agent file ${file} has no default export`)
      }
      if (!isAgentEntry(value)) {
        throw new Error(
          `Agent file ${file}: the default export is not an AgentEntry. Use defineAgent or definePlaceholder.`
        )
      }
      const known = entries.get(value.id)
      if (known) {
        throw new Error(
          `Agent id "${value.id}" is used by both ${known.file} and ${file}`
        )
      }
      const source: AgentSource = {
        path: file,
        text: await readFile(path, "utf8"),
      }
      entries.set(value.id, { entry: value, file, source })
    }
  }

  const all = [...entries.values()].map((item) => item.entry)
  const agents = all
    .filter((entry): entry is Agent => entry.kind === "agent")
    .sort((a, b) => a.id.localeCompare(b.id))
  const placeholders = all
    .filter((entry): entry is Placeholder => entry.kind === "placeholder")
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  const list: readonly AgentEntry[] = [...agents, ...placeholders]
  const byId = new Map(list.map((entry) => [entry.id, entry]))

  return {
    list: () => list,
    agents: () => agents,
    get: (id) => byId.get(id),
    getAgent: (id) => {
      const entry = byId.get(id)
      return entry?.kind === "agent" ? entry : undefined
    },
    source: (id) => entries.get(id)?.source,
  }
}
