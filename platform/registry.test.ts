import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { tickets } from "@/platform/define/triggers"
import {
  assertOneTicketAgent,
  loadRegistry,
  ticketAgentOf,
} from "@/platform/registry"

import type { Agent } from "@/platform/define"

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
        .filter((id) => known.includes(id)),
    ).toEqual(known)
    expect(
      registry
        .agents()
        .map((agent) => agent.id)
        .filter((id) => known.includes(id)),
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
      await Bun.file(join(fixtures, "fixture-agent.ts")).text(),
    )
    expect(registry.source("fixture-early")?.path).toBe(
      "agents/fixture-placeholder-early.ts",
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
      join(import.meta.dir, "../tests/fixtures/registry-dts"),
    )
    expect(withDeclaration.list().map((entry) => entry.id)).toEqual(["keep"])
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

  // Bug: a renamed skill folder leaves an agent with no skill in production,
  // and `agents check` in the CI of the project stays green.
  test("fails when an agent names a skill with no folder, and names both", async () => {
    const project = await mkdtemp(join(tmpdir(), "registry-skills-"))
    try {
      const agents = join(project, "agents")
      await mkdir(agents)
      // A plain object, because the alias does not resolve from a temp folder.
      await writeFile(
        join(agents, "coder.ts"),
        'export default { kind: "agent", id: "coder", description: "x", triggers: [], tools: [], policy: {}, prompt: () => "", workspace: { skills: ["tdd"] } }\n',
      )
      const message = await failure(agents)
      expect(message).toContain("coder")
      expect(message).toContain("tdd")

      await mkdir(join(project, "skills", "tdd"), { recursive: true })
      await writeFile(
        join(project, "skills", "tdd", "SKILL.md"),
        "---\nname: tdd\ndescription: Test first.\n---\n\nWrite the test first.\n",
      )
      const registry = await loadRegistry(agents)
      expect(
        registry.agentSkills?.("coder").map((skill) => skill.name),
      ).toEqual(["tdd"])
    } finally {
      await rm(project, { recursive: true })
    }
  })

  test("never shows an absolute path in an error", async () => {
    for (const name of ["duplicate", "no-default", "not-entry", "throws"]) {
      expect(await failure(bad(name))).not.toContain(bad(name))
    }
  })
})

// The bug: two agents claim one ticket. A tickets trigger with no
// repositories takes any repository, so a named repository must win, and a
// second such agent must fail the load (model pick spec 8).
describe("a tickets trigger with no repositories", () => {
  const named = {
    id: "shop-builder",
    triggers: [
      tickets({ label: "ready-for-shop-builder", repositories: ["Acme/Shop"] }),
    ],
  } as unknown as Agent
  const any = {
    id: "builder",
    triggers: [tickets({ label: "ready-for-builder" })],
  } as unknown as Agent

  test("a named repository wins, the other repositories go to the agent with none, and a second agent with none fails", () => {
    const registry = { agents: () => [any, named] }
    expect(ticketAgentOf(registry, "acme/shop")?.agent.id).toBe("shop-builder")
    expect(ticketAgentOf(registry, "acme/blog")).toEqual({
      agent: any,
      repository: "acme/blog",
      label: "ready-for-builder",
    })
    expect(() => assertOneTicketAgent([any, named])).not.toThrow()
    expect(() =>
      assertOneTicketAgent([any, named, { ...any, id: "other-builder" }]),
    ).toThrow(
      "The tickets triggers of both builder and other-builder name no repository.",
    )
  })
})
