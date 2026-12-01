// The Podman sandbox with a stand-in for the Podman binary, for what a real
// Podman cannot show on demand. The probes against containers are in
// podman.sandbox.ts.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { until } from "../../tests/support/service-process"
import { createPodmanSandbox } from "./podman"

// It answers `volume inspect` and hangs at each other command. As
// `podman unshare` does, it waits for a child that holds its pipes open.
const HANGS = `#!/bin/sh
[ "$1 $2" != "volume inspect" ] || { echo /nowhere; exit 0; }
sleep 30 &
echo "$!" >> "$0.children"
wait
`

let folder: string
let binary: string

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "podman-hangs-"))
  binary = join(folder, "podman")
  await writeFile(binary, HANGS)
  await chmod(binary, 0o755)
})

afterAll(async () => {
  await rm(folder, { recursive: true, force: true })
})

function isGone(pid: number): true | null {
  try {
    process.kill(pid, 0)
    return null
  } catch {
    return true
  }
}

// The bug: a hung Podman made the agent pages, the run lists and the Machine
// screen spin, as no read had a time limit. A kill of Podman alone also left
// its child to run.
test("a read for a screen fails in its time and leaves no process", async () => {
  const sandbox = createPodmanSandbox({
    instance: "test",
    binary,
    readLimits: { imageToolsMs: 500, storageMs: 500 },
  })

  await Promise.all([
    expect(sandbox.imageTools("agents-sandbox:1")).rejects.toThrow(
      "podman image did not answer"
    ),
    expect(sandbox.storage()).rejects.toThrow("did not answer"),
    expect(
      sandbox.volumeBytes(randomUUID(), { timeLimitMs: 500 })
    ).rejects.toThrow("podman unshare did not answer"),
  ])

  // One child for each command: image inspect, info, system df and unshare.
  const children = (await readFile(`${binary}.children`, "utf8"))
    .trim()
    .split("\n")
    .map(Number)
  expect(children).toHaveLength(4)
  for (const pid of children) {
    await until(`end of the process ${pid}`, () => isGone(pid), 2000)
  }
})
