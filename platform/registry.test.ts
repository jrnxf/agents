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

  test("keeps the files of each agent folder under the folder name", async () => {
    const registry = await loadRegistry(fixtures)
    const source = registry.source("fixture-agent")
    expect(source?.folder).toBe("agents/fixture-agent")
    expect(source?.entry).toBe("agents/fixture-agent/agent.ts")
    expect(source?.files.map((file) => file.path)).toEqual([
      "agents/fixture-agent/agent.ts",
    ])
    expect(source?.files[0]?.text).toBe(
      await Bun.file(join(fixtures, "fixture-agent", "agent.ts")).text(),
    )
    expect(registry.source("missing")).toBeUndefined()
  })

  test("imports only agent.ts, and lists the other files of the folder", async () => {
    // The throwing files prove that the loader never imports them. A
    // `.test.ts` file cannot live in the fixtures, because bun test runs it.
    const folder = await mkdtemp(join(tmpdir(), "registry-"))
    try {
      const boom = 'throw new Error("must not load")\n'
      // A plain object, because the alias does not resolve from a temp folder.
      const entry =
        'export default { kind: "placeholder", id: "plain", description: "x", order: 1 }\n'
      const agent = join(folder, "plain")
      await mkdir(join(agent, "tools"), { recursive: true })
      await mkdir(join(agent, "node_modules"))
      await mkdir(join(agent, "fixtures"))
      await writeFile(join(agent, "agent.ts"), entry)
      await writeFile(join(agent, "agent.test.ts"), boom)
      await writeFile(join(agent, "prompt.ts"), boom)
      await writeFile(join(agent, "tools", "helper.ts"), boom)
      await writeFile(join(agent, "logo.png"), new Uint8Array([137, 0, 1]))
      await writeFile(join(agent, ".DS_Store"), "x")
      await writeFile(join(agent, "node_modules", "dep.js"), boom)
      await writeFile(join(agent, "fixtures", "podman-df.json"), "{}")
      await writeFile(join(agent, "tools", "helper.spec.ts"), boom)
      await writeFile(join(folder, "README.md"), "Not an agent.")

      const registry = await loadRegistry(folder)
      expect(registry.list().map((item) => item.id)).toEqual(["plain"])
      const files = registry.source("plain")?.files ?? []
      expect(
        files.map((file) => [
          file.path.split("/").slice(1).join("/"),
          file.text === null,
        ]),
      ).toEqual([
        ["plain/agent.ts", false],
        ["plain/logo.png", true],
        ["plain/prompt.ts", false],
        ["plain/tools/helper.ts", false],
      ])
    } finally {
      await rm(folder, { recursive: true })
    }
  })

  test.each([
    ["a .ts file at the top", "stray.ts", "Move it to stray/agent.ts"],
    [
      "a folder with no agent.ts",
      "empty/notes.md",
      "Agent folder empty has no agent.ts",
    ],
  ])("fails on %s and says what to do", async (_name, file, expected) => {
    const folder = await mkdtemp(join(tmpdir(), "registry-"))
    try {
      await mkdir(join(folder, file, ".."), { recursive: true })
      await writeFile(join(folder, file), "export {}\n")
      expect(await failure(folder)).toContain(expected)
    } finally {
      await rm(folder, { recursive: true })
    }
  })

  test("fails when the id is not the folder name, and names both", async () => {
    const message = await failure(bad("wrong-id"))
    expect(message).toContain('"other-id"')
    expect(message).toContain('"wrong-id"')
  })

  test.each([
    [
      "a file with no default export",
      "no-default",
      /empty\/agent\.ts/,
      /default/,
    ],
    [
      "a default export that is not an agent entry",
      "not-entry",
      /half\/agent\.ts/,
      /AgentEntry/,
    ],
    ["a definition that throws", "throws", /broken\/agent\.ts/, /Not Valid/],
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
      await mkdir(join(agents, "coder"))
      await writeFile(
        join(agents, "coder", "agent.ts"),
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
    for (const name of ["wrong-id", "no-default", "not-entry", "throws"]) {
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
