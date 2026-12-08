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

// Bug: a follow-up copies the volume of the run before it, and loads a skill
// that the owner removed from the agent since.
test("a changed skill set goes to a new folder with only its skills, and the same set writes nothing again", async () => {
  const sandbox = createFakeSandbox()
  await sandbox.create("run-1", spec)
  const before = await placeAgentSkills(sandbox, "run-1", [
    skill("tdd", "Test first."),
    skill("old", "Removed later."),
  ])
  if (before === undefined) throw new Error("no plugin")

  await sandbox.copyVolume("run-1", "run-2", spec.image)
  await sandbox.create("run-2", spec)
  const after = await placeAgentSkills(sandbox, "run-2", [
    skill("tdd", "Test first."),
  ])
  if (after === undefined) throw new Error("no plugin")
  expect(after.path).not.toBe(before.path)
  expect(after.skills).toEqual(["tdd"])
  expect(
    text(await sandbox.readFile("run-2", `${after.path}/skills/tdd/SKILL.md`)),
  ).toContain("Test first.")
  expect(
    await sandbox.readFile("run-2", `${after.path}/skills/old/SKILL.md`),
  ).toBeUndefined()
  expect(
    text(
      await sandbox.readFile(
        "run-2",
        `${after.path}/.claude-plugin/plugin.json`,
      ),
    ),
  ).toBe('{"name":"shared"}\n')

  // A resume places the same set again: the finished folder stays as it is.
  const file = `${after.path}/skills/tdd/SKILL.md`
  await sandbox.writeFile("run-2", file, utf8("kept"))
  const again = await placeAgentSkills(sandbox, "run-2", [
    skill("tdd", "Test first."),
  ])
  expect(again?.path).toBe(after.path)
  expect(text(await sandbox.readFile("run-2", file))).toBe("kept")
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
