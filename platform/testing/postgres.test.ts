import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startPostgres } from "./postgres"

// An own temp dir keeps the test away from clusters of other test processes.
let sandbox = ""
let previousTmp: string | undefined

beforeAll(async () => {
  previousTmp = process.env.TMPDIR
  sandbox = await mkdtemp(join(tmpdir(), "agents-pg-test-"))
  process.env.TMPDIR = sandbox
})

afterAll(async () => {
  if (previousTmp === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = previousTmp
  await rm(sandbox, { recursive: true, force: true })
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function serverPid(folder: string): number {
  const file = join(folder, "data", "postmaster.pid")
  return Number(readFileSync(file, "utf8").split("\n")[0])
}

test("a new cluster sweeps the cluster of a killed owner", async () => {
  const source = join(import.meta.dir, "postgres.ts")
  const child = Bun.spawn(
    [
      "bun",
      "-e",
      `const { startPostgres } = await import(${JSON.stringify(source)});
       await startPostgres();
       console.log("ready");
       setInterval(() => {}, 1000);`,
    ],
    {
      env: { ...process.env, TMPDIR: sandbox },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const reader = child.stdout.getReader()
  let output = ""
  while (!output.includes("ready")) {
    const { done, value } = await reader.read()
    if (done) throw new Error(`child ended early: ${output}`)
    output += new TextDecoder().decode(value)
  }

  const folders = readdirSync(sandbox).filter((n) => n.startsWith("agents-pg-"))
  expect(folders).toHaveLength(1)
  const orphan = join(sandbox, folders[0] as string)
  const pid = serverPid(orphan)

  child.kill("SIGKILL")
  await child.exited
  expect(alive(pid)).toBe(true)

  const fresh = await startPostgres()
  try {
    expect(alive(pid)).toBe(false)
    expect(existsSync(orphan)).toBe(false)
  } finally {
    await fresh.stop()
    if (alive(pid)) process.kill(pid, "SIGKILL")
  }
}, 60_000)
