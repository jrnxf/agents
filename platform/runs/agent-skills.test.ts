import { expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  placeAgentSkills,
  pluginFolder,
  readAgentSkill,
  type AgentSkill,
} from "./agent-skills"
import { createFakeSandbox } from "@/platform/sandbox/fake"

const utf8 = (text: string) => new TextEncoder().encode(text)
const text = (bytes: Uint8Array | undefined) =>
  bytes === undefined ? undefined : new TextDecoder().decode(bytes)

function skill(name: string, body: string): AgentSkill {
  return {
    name,
    description: `The skill ${name}.`,
    userInvocable: true,
    files: [
      {
        path: "SKILL.md",
        bytes: utf8(`---\nname: ${name}\ndescription: x\n---\n\n${body}\n`),
      },
    ],
  }
}

const spec = {
  image: "agents-sandbox:test",
  limits: { memoryMb: 512, cpus: 1, pids: 64, diskMb: 1024 },
}

// Bug: a follow-up copies the volume of the run before it. It loads a skill
// that the owner removed since, or a file that code of that run changed.
test("each placement makes the plugin folder again with only the current skills", async () => {
  const sandbox = createFakeSandbox()
  await sandbox.create("run-1", spec)
  await placeAgentSkills(sandbox, "run-1", [
    skill("tdd", "Test first."),
    skill("old", "Removed later."),
  ])
  await sandbox.copyVolume("run-1", "run-2", spec.image)
  await sandbox.create("run-2", spec)
  const file = `${pluginFolder}/skills/tdd/SKILL.md`
  await sandbox.writeFile("run-2", file, utf8("changed by the run"))

  const plugin = await placeAgentSkills(sandbox, "run-2", [
    skill("tdd", "Test first."),
  ])
  expect(plugin?.path).toBe(pluginFolder)
  expect(plugin?.skills).toEqual(["tdd"])
  expect(text(await sandbox.readFile("run-2", file))).toContain("Test first.")
  expect(
    await sandbox.readFile("run-2", `${pluginFolder}/skills/old/SKILL.md`),
  ).toBeUndefined()
  expect(
    text(
      await sandbox.readFile(
        "run-2",
        `${pluginFolder}/.claude-plugin/plugin.json`,
      ),
    ),
  ).toBe('{"name":"shared"}\n')
})

// Bug: a script of a skill loses its executable bit in the volume, so the
// command that the skill gives fails with "Permission denied" in the run.
test("an executable file fails the read, and the reason names no host path", async () => {
  const folder = mkdtempSync(join(tmpdir(), "agent-skills-"))
  try {
    mkdirSync(join(folder, "tdd", "scripts"), { recursive: true })
    writeFileSync(
      join(folder, "tdd", "SKILL.md"),
      "---\nname: tdd\ndescription: x\n---\n",
    )
    writeFileSync(join(folder, "tdd", "scripts", "run.sh"), "echo hi\n")
    chmodSync(join(folder, "tdd", "scripts", "run.sh"), 0o755)
    const error = await readAgentSkill(folder, "tdd").then(
      () => undefined,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(Error)
    const message = error instanceof Error ? error.message : ""
    expect(message).toContain("skills/tdd/scripts/run.sh is executable")
    expect(message).not.toContain(folder)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
