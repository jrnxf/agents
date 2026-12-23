// The state check of a continue (retry from a workspace spec 3.3), run for
// real with `sh` and `git` on a folder that stands in for /work.

import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { closeSync, existsSync, openSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { parseStateCheck, stateCheckScript } from "./continue"

const folders: string[] = []

afterEach(async () => {
  await Promise.all(
    folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

function run(cwd: string, command: string, args: string[]) {
  return spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  })
}

describe("the state check of a continue", () => {
  test("a continue after a memory kill fails on a stale git lock", async () => {
    const work = await mkdtemp(join(tmpdir(), "state-check-"))
    folders.push(work)
    const repo = join(work, "repo")
    const configDir = join(work, ".claude-config")
    await mkdir(repo)
    expect(run(repo, "git", ["init", "--quiet"]).status).toBe(0)
    await writeFile(join(repo, "a.txt"), "one\n")
    expect(run(repo, "git", ["add", "a.txt"]).status).toBe(0)
    expect(run(repo, "git", ["commit", "--quiet", "-m", "one"]).status).toBe(0)
    // The memory kill: a half-done edit and the lock of a git process that
    // the kernel killed. The session file is in the folder of its project.
    await writeFile(join(repo, "a.txt"), "one\ntw")
    await writeFile(join(repo, ".git", "index.lock"), "")
    const sessionId = "0b5c1d2e-3f40-4a51-8b62-7c83d94e0f15"
    await mkdir(join(configDir, "projects", "-work-repo"), { recursive: true })
    await writeFile(
      join(configDir, "projects", "-work-repo", `${sessionId}.jsonl`),
      '{"type":"user"}\n{"type":"assi',
    )

    const check = run(work, "sh", [
      "-c",
      stateCheckScript({ repo, configDir, sessionId }),
    ])
    expect(check.status).toBe(0)

    expect(parseStateCheck(check.stdout)).toEqual({
      lock: "removed",
      status: [" M a.txt"],
      statusCut: false,
      statusError: null,
      sessionBytes: 29,
    })
    // The model's first git command after the check works.
    const commit = run(repo, "git", ["commit", "--quiet", "-am", "two"])
    expect(commit.stderr).toBe("")
    expect(commit.status).toBe(0)
  })

  // The scan reads /proc, so it runs on Linux only (the sandbox and CI). The
  // sandbox image runs it with dash, so the test does too.
  const dash = Bun.which("dash")
  test.skipIf(!existsSync("/proc/self/fd") || dash === null)(
    "a continue keeps a git lock that a live process holds open",
    async () => {
      const work = await mkdtemp(join(tmpdir(), "state-check-"))
      folders.push(work)
      const repo = join(work, "repo")
      await mkdir(repo)
      expect(run(repo, "git", ["init", "--quiet"]).status).toBe(0)
      const lock = join(repo, ".git", "index.lock")
      await writeFile(lock, "")
      // This test process stands for a git process that still writes.
      const fd = openSync(lock, "r")
      try {
        const check = run(work, dash ?? "dash", [
          "-c",
          stateCheckScript({ repo, configDir: work, sessionId: null }),
        ])
        expect(check.status).toBe(0)
        expect(parseStateCheck(check.stdout).lock).toBe("held")
        expect(existsSync(lock)).toBe(true)
      } finally {
        closeSync(fd)
      }
    },
  )
})
