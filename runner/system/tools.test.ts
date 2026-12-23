// The bug: a `ps` that an agent writes into a folder of the runner's `PATH`
// runs as the runner, outside the sandbox of the agent.
import { expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeSystemProcesses } from "../thread/process"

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
