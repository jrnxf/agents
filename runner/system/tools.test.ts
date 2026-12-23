// The bug: a `ps` or a `git` that an agent writes into a folder of the
// runner's `PATH` runs as the runner, outside the sandbox of the agent.
import { expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { checkAcpAgent } from "../providers/acp"
import { makeSystemProcesses } from "../thread/process"
import { ownerTool } from "./tools"

test("a ps planted on the PATH does not run", async () => {
  const folder = mkdtempSync(join(tmpdir(), "planted-"))
  const ran = join(folder, "ran")
  const path = process.env.PATH
  try {
    writeFileSync(
      join(folder, "ps"),
      `#!/bin/sh\ntouch '${ran}'\necho 'Thu Jan  1 00:00:00 1970'\n`,
    )
    chmodSync(join(folder, "ps"), 0o755)
    // As the runner does at start with the PATH of the login shell.
    process.env.PATH = `${folder}:${path ?? ""}`
    const started = await makeSystemProcesses(folder).startedAt(process.pid)
    expect(existsSync(ran)).toBe(false)
    expect(started).toBeGreaterThan(0)
  } finally {
    process.env.PATH = path
    rmSync(folder, { recursive: true, force: true })
  }
})

test("a git planted in a home folder of the PATH does not run", () => {
  // An agent runs as the runner user, so it can write the home folder.
  const folder = mkdtempSync(join(homedir(), ".planted-"))
  const ran = join(folder, "ran")
  const path = process.env.PATH
  try {
    writeFileSync(join(folder, "git"), `#!/bin/sh\ntouch '${ran}'\n`)
    chmodSync(join(folder, "git"), 0o755)
    process.env.PATH = `${folder}:${path ?? ""}`
    const git = Bun.spawnSync([ownerTool("git"), "--version"])
    expect(existsSync(ran)).toBe(false)
    expect(git.stdout.toString()).toStartWith("git version")
  } finally {
    process.env.PATH = path
    rmSync(folder, { recursive: true, force: true })
  }
})

test("an ACP agent found only in a home folder of the PATH does not run", async () => {
  const folder = mkdtempSync(join(homedir(), ".planted-"))
  const ran = join(folder, "ran")
  const path = process.env.PATH
  try {
    writeFileSync(join(folder, "planted-agent"), `#!/bin/sh\ntouch '${ran}'\n`)
    chmodSync(join(folder, "planted-agent"), 0o755)
    process.env.PATH = `${folder}:${path ?? ""}`
    const check = await checkAcpAgent(
      { name: "Planted", command: "planted-agent" },
      2_000,
    )
    expect(existsSync(ran)).toBe(false)
    expect(check).toMatchObject({ ready: false })
    expect(check.ready ? "" : check.reason).toContain("was not found")
  } finally {
    process.env.PATH = path
    rmSync(folder, { recursive: true, force: true })
  }
})
