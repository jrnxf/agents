import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadRegistry } from "@/platform/registry"

const bad = (name: string) =>
  join(import.meta.dir, "../tests/fixtures/registry-bad", name)
const fixtures = join(import.meta.dir, "../tests/fixtures/agents")

async function failure(folder: string | string[]): Promise<string> {
  try {
    await loadRegistry(folder)
  } catch (error) {
    return (error as Error).message
  }
  throw new Error("expected a throw")
}

describe("loadRegistry", () => {
  test("lists real agents first, then placeholders by order, and gets an entry by id", async () => {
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

    expect(registry.get("fixture-agent")?.kind).toBe("agent")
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

  test("skips test files, declaration files, prompt files and subfolders", async () => {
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

    const withDeclaration = await loadRegistry(
      join(import.meta.dir, "../tests/fixtures/registry-dts")
    )
    expect(withDeclaration.list().map((entry) => entry.id)).toEqual(["keep"])
  })

  test("loads every folder, and fails when a private agent takes an id of a public one", async () => {
    // A private agent with the id of a public one would replace it in
    // silence, so the load must fail and name both files.
    const parent = await mkdtemp(join(tmpdir(), "registry-"))
    try {
      const entry = (id: string) =>
        `export default { kind: "placeholder", id: "${id}", description: "x", order: 1 }\n`
      const pub = join(parent, "agents")
      const priv = join(parent, "private-agents")
      await mkdir(pub)
      await mkdir(priv)
      await writeFile(join(pub, "one.ts"), entry("one"))
      await writeFile(join(priv, "two.ts"), entry("two"))
      const registry = await loadRegistry([pub, priv])
      expect(registry.list().map((item) => item.id)).toEqual(["one", "two"])
      expect(registry.source("two")?.path).toBe("private-agents/two.ts")

      await writeFile(join(priv, "clash.ts"), entry("one"))
      const message = await failure([pub, priv])
      expect(message).toContain("agents/one.ts")
      expect(message).toContain("private-agents/clash.ts")
      expect(message).not.toContain(parent)
    } finally {
      await rm(parent, { recursive: true })
    }
  })

  test("fails on a duplicate id and names both files", async () => {
    const message = await failure(bad("duplicate"))
    expect(message).toContain("same-id")
    expect(message).toContain("a.ts")
    expect(message).toContain("b.ts")
  })

  test.each([
    ["a file with no default export", "no-default", /empty\.ts/, /default/],
    [
      "a default export that is not an agent entry",
      "not-entry",
      /half\.ts|string\.ts/,
      /AgentEntry/,
    ],
    ["a definition that throws", "throws", /broken\.ts/, /Not Valid/],
  ])("fails on %s and names the file", async (_name, folder, file, cause) => {
    const message = await failure(bad(folder))
    expect(message).toMatch(file)
    expect(message).toMatch(cause)
  })

  test("never shows an absolute path in an error", async () => {
    for (const name of ["duplicate", "no-default", "not-entry", "throws"]) {
      expect(await failure(bad(name))).not.toContain(bad(name))
    }
  })
})
