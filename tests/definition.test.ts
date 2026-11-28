// Criterion 1 (spec 15): a new agent is one file in `agents/` plus its tools,
// and adding the fixture agents changes no file in `platform/` or `web/`.
//
// A git diff against a base commit would depend on the history, so it is not
// stable in CI. This test checks the cause instead:
//
// 1. The fixture agents and the real agents load through the registry from
//    their own folders, with no registration step.
// 2. No source file in `platform/` or `web/` imports from `agents/` or from
//    `tests/`. So the platform cannot depend on an agent file.
// 3. No source file in `platform/` or `web/` names an agent id in a string.
//    So the platform cannot special-case an agent.
//
// If a file has to name an agent, this test fails. Add it to `knownNames`
// below only with a reason, as the owner sees that list.

import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { dirname, join, normalize, relative } from "node:path"

import { loadRegistry } from "@/platform/registry"

const root = join(import.meta.dir, "..")

// Source of the platform and of the UI. Tests of the platform may name agents:
// they are not the platform.
async function sourceFiles(folder: string): Promise<string[]> {
  const found: string[] = []
  for await (const path of new Bun.Glob(`${folder}/**/*.{ts,tsx}`).scan({
    cwd: root,
  })) {
    if (path.includes("/node_modules/") || path.includes("/dist/")) continue
    if (/\.(test|spec)\.tsx?$/.test(path) || path.endsWith(".d.ts")) continue
    found.push(path)
  }
  return found.sort()
}

// The folder that an import points into, relative to the repository root.
// `@/` is the repository root in `platform/` and `web/src/` in `web/`.
function target(file: string, specifier: string): string | undefined {
  if (specifier.startsWith("@platform/")) {
    return join("platform", specifier.slice("@platform/".length))
  }
  if (specifier.startsWith("@/")) {
    const base = file.startsWith("web/") ? "web/src" : "."
    return normalize(join(base, specifier.slice(2)))
  }
  if (specifier.startsWith(".")) {
    return normalize(join(dirname(file), specifier))
  }
  return undefined
}

function imports(text: string): string[] {
  const found: string[] = []
  const pattern = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g
  for (const match of text.matchAll(pattern)) {
    if (match[1] !== undefined) found.push(match[1])
  }
  return found
}

function isAgentCode(path: string): boolean {
  return (
    path === "agents" ||
    path.startsWith("agents/") ||
    path === "tests" ||
    path.startsWith("tests/")
  )
}

// A line that is only a comment does not name an agent in the code.
function codeLines(text: string): string[] {
  return text.split("\n").filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
}

// Files of the UI that name an agent today. They hold the clickable prototype
// data and its mock actions, which `web/src/api/` is replacing. Each entry is a
// defect to remove, not a pattern to copy. See the report of T45.
const knownNames = new Map<string, string>([
  [
    "web/src/lib/data.ts",
    "prototype data: the agent list, runs and the file name of daily-digest",
  ],
  [
    "web/src/app/store.tsx",
    "prototype reducer: the text of a manual run for daily-digest",
  ],
])

const folders = ["platform", "web/src"]

describe("criterion 1: a new agent changes no file in platform/ or web/", () => {
  test("the real agents and the fixture agents load from their own folders", async () => {
    const real = await loadRegistry(join(root, "agents"))
    const fixtures = await loadRegistry(join(root, "tests/fixtures/agents"))
    expect(real.list().map((entry) => entry.id)).toEqual([
      "daily-digest",
      "event-watcher",
      "long-research",
      "coding-agent",
    ])
    expect(fixtures.list().length).toBeGreaterThanOrEqual(9)
    // A fixture agent adds an id and takes none of a real agent.
    const taken = new Set(real.list().map((entry) => entry.id))
    for (const entry of fixtures.list()) expect(taken.has(entry.id)).toBe(false)
    // Each entry keeps the text of its own file, so the UI can show it.
    for (const entry of [...real.list(), ...fixtures.list()]) {
      const source = (real.source(entry.id) ?? fixtures.source(entry.id))?.text
      expect(source).toContain(entry.id)
    }
  })

  test("the platform and the UI have source files to check", async () => {
    // A guard: an empty list would make the next two tests pass for no reason.
    expect((await sourceFiles("platform")).length).toBeGreaterThan(20)
    expect((await sourceFiles("web/src")).length).toBeGreaterThan(10)
  })

  test("no source file of platform/ or web/ imports from agents/ or tests/", async () => {
    const offenders: string[] = []
    for (const folder of folders) {
      for (const file of await sourceFiles(folder)) {
        const text = await readFile(join(root, file), "utf8")
        for (const specifier of imports(text)) {
          const path = target(file, specifier)
          if (path !== undefined && isAgentCode(relative(".", path))) {
            offenders.push(`${file} imports ${specifier}`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  test("no source file of platform/ or web/ names an agent id", async () => {
    const real = await loadRegistry(join(root, "agents"))
    const fixtures = await loadRegistry(join(root, "tests/fixtures/agents"))
    const ids = [...real.list(), ...fixtures.list()].map((entry) => entry.id)
    const offenders: string[] = []
    for (const folder of folders) {
      for (const file of await sourceFiles(folder)) {
        if (knownNames.has(file)) continue
        const lines = codeLines(await readFile(join(root, file), "utf8"))
        for (const id of ids) {
          const literal = new RegExp(`["'\`]${id}["'\`]`)
          if (lines.some((line) => literal.test(line))) {
            offenders.push(`${file} names "${id}"`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  test("each known name still exists, so the list shrinks and never rots", async () => {
    for (const file of knownNames.keys()) {
      const text = await readFile(join(root, file), "utf8")
      expect(text).toContain("daily-digest")
    }
  })
})
