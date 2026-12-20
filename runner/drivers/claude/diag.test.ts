// Temporary diagnostic of the Linux start time. Removed before merge.
import { expect, test } from "bun:test"
import { spawn, spawnSync } from "node:child_process"

import { parseStart, psEnv } from "./process"

test("diagnostic: ps start against the wall clock", async () => {
  const diffs: number[] = []
  for (let i = 0; i < 40; i++) {
    const before = Date.now()
    const child = spawn("sleep", ["5"], { stdio: "ignore" })
    const ps = spawnSync("ps", ["-o", "lstart=", "-p", String(child.pid)], {
      env: psEnv(),
    })
    const start = parseStart(String(ps.stdout))
    diffs.push(
      start === null ? Number.NaN : start - Math.floor(before / 1_000) * 1_000,
    )
    child.kill("SIGKILL")
    await Bun.sleep(37)
  }
  const info = spawnSync("sh", [
    "-c",
    "grep btime /proc/stat; cat /proc/uptime; date +%s.%N; ps --version; readlink -f /bin/sh; echo $SHELL",
  ])
  expect(JSON.stringify({ diffs, info: String(info.stdout) })).toBe("")
})
