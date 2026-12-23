// The bug: a `ps` or a `git` that an agent writes into a folder of the
// runner's `PATH` runs as the runner, outside the sandbox of the agent.
import { expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { agentCommand } from "../drivers/acp/driver"
import { checkAcpAgent } from "../providers/acp"
import { makeSystemProcesses } from "../thread/process"
import { ownerTool, scriptCommand } from "./tools"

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

test("an owner tool that no trusted folder holds throws", () => {
  expect(() => ownerTool("no-such-tool-for-the-runner")).toThrow(
    "was not found",
  )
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
    expect(() =>
      agentCommand("no-such-agent-for-the-runner", "/usr/bin:/bin"),
    ).toThrow("was not found")
  } finally {
    process.env.PATH = path
    rmSync(folder, { recursive: true, force: true })
  }
})

// A script from npm, as codex, names `#!/usr/bin/env node`, and env looks up
// `node` on the PATH of the child, ahead of the folder of the owner's own.
test("a trusted script runs its interpreter from a trusted folder", () => {
  const folder = mkdtempSync(join(homedir(), ".planted-"))
  const ran = join(folder, "ran")
  try {
    writeFileSync(join(folder, "sh"), `#!/bin/sh\ntouch '${ran}'\n`)
    chmodSync(join(folder, "sh"), 0o755)
    const script = join(folder, "tool")
    writeFileSync(script, "#!/usr/bin/env sh\necho real\n")
    chmodSync(script, 0o755)
    const path = `${folder}:/usr/bin:/bin`
    const run = Bun.spawnSync(scriptCommand(script, path), {
      env: { ...process.env, PATH: path },
    })
    expect(existsSync(ran)).toBe(false)
    expect(run.stdout.toString()).toBe("real\n")
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("an interpreter in a folder that an agent can write is refused", () => {
  const folder = mkdtempSync(join(homedir(), ".planted-"))
  const ran = join(folder, "ran")
  try {
    writeFileSync(join(folder, "node"), `#!/bin/sh\ntouch '${ran}'\n`)
    chmodSync(join(folder, "node"), 0o755)
    const script = join(folder, "tool")
    writeFileSync(script, `#!${join(folder, "node")}\n`)
    chmodSync(script, 0o755)
    expect(() => scriptCommand(script, "/usr/bin:/bin")).toThrow(
      "is in a folder that the runner does not trust",
    )
    expect(existsSync(ran)).toBe(false)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("an ACP agent named by an absolute path in a home folder does not run", async () => {
  const folder = mkdtempSync(join(homedir(), ".planted-"))
  const ran = join(folder, "ran")
  try {
    const agent = join(folder, "planted-agent")
    writeFileSync(agent, `#!/bin/sh\ntouch '${ran}'\n`)
    chmodSync(agent, 0o755)
    const check = await checkAcpAgent(
      { name: "Planted", command: agent },
      2_000,
    )
    expect(existsSync(ran)).toBe(false)
    expect(check).toMatchObject({ ready: false })
    expect(check.ready ? "" : check.reason).toContain(
      "is in a folder that the runner does not trust",
    )
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("a home link swapped after the check does not run", () => {
  const folder = mkdtempSync(join(homedir(), ".planted-"))
  const ran = join(folder, "ran")
  try {
    const planted = join(folder, "planted")
    writeFileSync(planted, `#!/bin/sh\ntouch '${ran}'\n`)
    chmodSync(planted, 0o755)
    const link = join(folder, "agent")
    symlinkSync("/bin/echo", link)
    const argv = agentCommand(link, "/usr/bin:/bin")
    // The agent points the link at its own script after the check.
    rmSync(link)
    symlinkSync(planted, link)
    Bun.spawnSync([...argv, "hi"])
    expect(existsSync(ran)).toBe(false)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

// An interpreter that is missing at the check could be made before the spawn.
test("a missing interpreter is refused", () => {
  const folder = mkdtempSync(join(homedir(), ".planted-"))
  try {
    const script = join(folder, "tool")
    writeFileSync(script, `#!${join(folder, "node")}\n`)
    expect(() => scriptCommand(script, "/usr/bin:/bin")).toThrow(
      "was not found",
    )
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

// A shared folder that others can write, on each stock Mac and Linux. An agent
// makes a folder of its own there, owned by the runner user with mode 755.
const shared =
  process.platform === "darwin"
    ? "/Library/Caches"
    : process.platform === "linux"
      ? "/dev/shm"
      : undefined

test.skipIf(shared === undefined)(
  "a folder below one that others can write is not trusted (skips only on a system other than macOS and Linux)",
  () => {
    const stock = shared ?? "/nowhere"
    if (!existsSync(stock) || (statSync(stock).mode & 0o002) === 0) {
      throw new Error(`${stock} is missing or others cannot write it`)
    }
    const folder = mkdtempSync(join(stock, "planted-"))
    const ran = join(folder, "ran")
    const path = process.env.PATH
    try {
      chmodSync(folder, 0o755)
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
  },
)
