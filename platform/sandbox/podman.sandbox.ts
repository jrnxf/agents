// The Podman sandbox against a real container: the contract that the fake
// also meets, and the probes of M4 criteria 29 and 31 from inside the
// container. Run it with `bun run test:sandbox`. It is not part of
// `bun run check`, because a machine may have no Podman (M4 10).
//
// The bug these probes catch: "a command of an agent reads a secret of the
// service", or takes the memory or the processes of the host.
//
// It needs rootless Podman and the image below on the machine. It pulls
// nothing: SANDBOX_TEST_IMAGE names another local image.

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  runToEnd,
  sandboxContract,
  testRunId,
} from "../../tests/support/sandbox"
import { createPodmanSandbox } from "./podman"
import type { SandboxSpec } from "./types"

const image =
  process.env.SANDBOX_TEST_IMAGE ?? "docker.io/library/debian:13-slim"

const spec: SandboxSpec = {
  image,
  limits: { memoryMb: 256, cpus: 1, pids: 64, diskMb: 1024 },
}

const sandbox = createPodmanSandbox()
const TIMEOUT_MS = 60_000

beforeAll(async () => {
  const found = Bun.spawnSync(["podman", "image", "exists", image])
  if (found.exitCode !== 0) {
    throw new Error(
      `The image ${image} is not on this machine. Pull it with: podman pull ${image}`
    )
  }
})

sandboxContract({ name: "podman", sandbox, spec, timeoutMs: TIMEOUT_MS })

describe("the Podman sandbox seen from inside", () => {
  const runId = testRunId()
  const canary = `M4-CANARY-${randomUUID()}`
  // Variables the service has (its database, the proxy of the host) and
  // variables the claude child gets (spec 5.11). Podman runs with them in
  // its env, as under the service.
  const secrets = {
    DATABASE_URL: `postgres://agents:${canary}@localhost/agents`,
    CLAUDE_CODE_OAUTH_TOKEN: `${canary}-plan`,
    ANTHROPIC_API_KEY: `${canary}-api`,
    CLAUDE_CONFIG_DIR: `/home/user/${canary}`,
    HTTPS_PROXY: `http://${canary}@proxy.example.com:3128`,
    https_proxy: `http://${canary}@proxy.example.com:3128`,
  }
  const saved: Record<string, string | undefined> = {}
  let hostDir = ""

  beforeAll(async () => {
    for (const [name, value] of Object.entries(secrets)) {
      saved[name] = process.env[name]
      process.env[name] = value
    }
    // A file of the host, in a temp folder and next to the service.
    hostDir = await mkdtemp(join(tmpdir(), "m4-sandbox-"))
    await writeFile(join(hostDir, "secret.txt"), canary)
    await sandbox.create(runId, spec)
  }, TIMEOUT_MS)

  afterAll(async () => {
    await sandbox.remove(runId)
    await rm(hostDir, { recursive: true, force: true })
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }, TIMEOUT_MS)

  test(
    "a command sees no env of the service or of the claude child (29)",
    async () => {
      const status = await runToEnd(
        sandbox,
        runId,
        "env; cat /proc/[0-9]*/environ 2> /dev/null | tr '\\0' '\\n'"
      )
      expect(status.state).toBe("ended")
      if (status.state !== "ended") return
      expect(status.output).toContain("PATH=")
      expect(status.output).not.toContain(canary)
      for (const name of Object.keys(secrets)) {
        expect(status.output).not.toMatch(new RegExp(`^${name}=`, "m"))
      }
    },
    TIMEOUT_MS
  )

  test(
    "a command finds no file of the host outside its volume (29)",
    async () => {
      // The canary is split, so the command line of grep does not hold it.
      const half = Math.floor(canary.length / 2)
      const status = await runToEnd(
        sandbox,
        runId,
        `a='${canary.slice(0, half)}'; b='${canary.slice(half)}'
n=$(grep -rlsF --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev "$a$b" / | wc -l)
echo "matches=$n"; ls -d '${hostDir}' 2>&1; echo "user=$(id -u)"`
      )
      expect(status.state).toBe("ended")
      if (status.state !== "ended") return
      // Some files of the image are not readable by the user, so grep
      // exits 2. The count of matches is what counts.
      expect(status.output).toContain("matches=0")
      expect(status.output).toContain("No such file or directory")
      expect(status.output).toContain("user=1000")
    },
    TIMEOUT_MS
  )

  test(
    "a command over the memory limit dies, and the container lives (31)",
    async () => {
      // The shell holds 400 MiB in a variable, over the limit of 256 MiB.
      const big = await runToEnd(
        sandbox,
        runId,
        'x=$(head -c 400m /dev/zero | tr "\\0" a); echo "kept=${#x}"'
      )
      expect(big.state).toBe("ended")
      if (big.state !== "ended") return
      expect(big.exitCode).not.toBe(0)
      expect(big.output).not.toContain("kept=")

      const small = await runToEnd(
        sandbox,
        runId,
        'x=$(head -c 40m /dev/zero | tr "\\0" a); echo "kept=${#x}"'
      )
      expect(small).toMatchObject({ state: "ended", exitCode: 0 })
      if (small.state === "ended")
        expect(small.output).toContain("kept=41943040")
    },
    TIMEOUT_MS
  )

  test(
    "a fork loop stops at the process limit, and the container lives (31)",
    async () => {
      const loop = await runToEnd(
        sandbox,
        runId,
        // At the limit a fork fails and the shell exits. The trap then ends
        // the whole process group with the kill built into the shell, else
        // the sleeps stay and no later command can fork.
        "trap 'kill -s TERM 0' EXIT; i=0; while [ $i -lt 200 ]; do sleep 300 & i=$((i+1)); done"
      )
      expect(loop.state).toBe("ended")
      if (loop.state !== "ended") return
      expect(loop.output).toMatch(/fork|resource temporarily unavailable/i)

      // 20 processes at once fit under the limit only when no sleep of the
      // loop is left.
      const after = await runToEnd(
        sandbox,
        runId,
        "i=0; while [ $i -lt 20 ]; do sleep 0.2 & i=$((i+1)); done; wait; echo alive"
      )
      expect(after).toEqual({ state: "ended", exitCode: 0, output: "alive\n" })
    },
    TIMEOUT_MS
  )
})
