import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadRegistry } from "@/platform/registry"

const bad = (name: string) =>
  join(import.meta.dir, "../tests/fixtures/registry-bad", name)
const fixtures = join(import.meta.dir, "../tests/fixtures/agents")

async function failure(folder: string): Promise<string> {
  try {
    await loadRegistry(folder)
  } catch (error) {
    return (error as Error).message
  }
  throw new Error("expected a throw")
}

describe("the real agents folder", () => {
  test("holds the digest and the three later agents as placeholders in spec order", async () => {
    const registry = await loadRegistry(join(import.meta.dir, "../agents"))
    const list = registry.list()
    expect(list.map((entry) => [entry.id, entry.kind])).toEqual([
      ["daily-digest", "agent"],
      ["event-watcher", "placeholder"],
      ["long-research", "placeholder"],
      ["coding-agent", "placeholder"],
    ])
    const orders = list.flatMap((entry) =>
      entry.kind === "placeholder" ? [entry.order] : []
    )
    expect(orders).toEqual([2, 3, 4])
    for (const entry of list)
      expect(entry.description.length).toBeGreaterThan(10)
  })
})

describe("loadRegistry", () => {
  test("lists real agents first, then placeholders by order", async () => {
    const registry = await loadRegistry(fixtures)
    // Other fixture agents may join the folder. This test checks the order of
    // the ones it knows: real agents first, then placeholders by order.
    const known = [
      "echo",
      "fixture-agent",
      "fixture-early",
      "fixture-placeholder",
    ]
    expect(
      registry
        .list()
        .map((entry) => entry.id)
        .filter((id) => known.includes(id))
    ).toEqual(known)
    expect(
      registry
        .agents()
        .map((agent) => agent.id)
        .filter((id) => known.includes(id))
    ).toEqual(["echo", "fixture-agent"])
  })

  test("gets an entry by id and narrows the type", async () => {
    const registry = await loadRegistry(fixtures)
    const entry = registry.get("fixture-agent")
    expect(entry?.kind).toBe("agent")
    expect(registry.get("fixture-early")?.kind).toBe("placeholder")
    expect(registry.get("missing")).toBeUndefined()
    expect(registry.getAgent("fixture-agent")?.tools).toHaveLength(1)
    expect(registry.getAgent("fixture-early")).toBeUndefined()
  })

  test("keeps the file of each entry under the folder name", async () => {
    const registry = await loadRegistry(fixtures)
    const source = registry.source("fixture-agent")
    expect(source?.path).toBe("agents/fixture-agent.ts")
    expect(source?.text).toBe(
      await Bun.file(join(fixtures, "fixture-agent.ts")).text()
    )
    expect(registry.source("fixture-early")?.path).toBe(
      "agents/fixture-placeholder-early.ts"
    )
    expect(registry.source("missing")).toBeUndefined()
  })

  test("skips test files, prompt files and subfolders", async () => {
    // The throwing files prove that the loader never imports them. A
    // `.test.ts` file cannot live in the fixtures, because bun test runs it.
    const folder = await mkdtemp(join(tmpdir(), "registry-"))
    try {
      const boom = 'throw new Error("must not load")\n'
      // A plain object, because the alias does not resolve from a temp folder.
      const entry =
        'export default { kind: "placeholder", id: "plain", description: "x", order: 1 }\n'
      await writeFile(join(folder, "ok.ts"), entry)
      await writeFile(join(folder, "ok.test.ts"), boom)
      await writeFile(join(folder, "ok-prompt.ts"), boom)
      await writeFile(join(folder, "notes.md"), boom)
      await mkdir(join(folder, "tools"))
      await writeFile(join(folder, "tools", "helper.ts"), boom)
      const registry = await loadRegistry(folder)
      expect(registry.list().map((item) => item.id)).toEqual(["plain"])
    } finally {
      await rm(folder, { recursive: true })
    }
  })

  test("fails on a duplicate id and names both files", async () => {
    const message = await failure(bad("duplicate"))
    expect(message).toContain("same-id")
    expect(message).toContain("a.ts")
    expect(message).toContain("b.ts")
  })

  test("fails on a file with no default export", async () => {
    const message = await failure(bad("no-default"))
    expect(message).toContain("empty.ts")
    expect(message).toContain("default")
  })

  test("fails on a default export that is not an agent entry", async () => {
    const message = await failure(bad("not-entry"))
    expect(message).toMatch(/half\.ts|string\.ts/)
    expect(message).toContain("AgentEntry")
  })

  test("fails on a definition that throws and names the file", async () => {
    const message = await failure(bad("throws"))
    expect(message).toContain("broken.ts")
    expect(message).toContain("Not Valid")
  })

  test("never shows an absolute path in an error", async () => {
    for (const name of ["duplicate", "no-default", "not-entry", "throws"]) {
      expect(await failure(bad(name))).not.toContain(bad(name))
    }
  })

  test("fails when the folder is missing", async () => {
    expect(await failure(bad("nope"))).toContain("nope")
  })

  test("skips declaration files", async () => {
    const registry = await loadRegistry(
      join(import.meta.dir, "../tests/fixtures/registry-dts")
    )
    expect(registry.list().map((entry) => entry.id)).toEqual(["keep"])
  })
})
