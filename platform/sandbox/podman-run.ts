// One Podman command, for the sandbox (podman.ts) and the egress proxy
// (egress.ts). With a time limit, a command that does not answer in it is
// killed, and the call throws `no_answer`. A read that a screen, a new run,
// the disk watch or the sweeper waits for has one, so a hung Podman blocks
// none of them.

import { tmpdir } from "node:os"

import { SandboxError } from "./types"

/**
 * How long each Podman command of a list of the containers or the volumes
 * may take. Measured with 40 volumes at a load of 26 on 12 processors: up to
 * 224 ms.
 */
export const LIST_LIMIT_MS = 5_000

/**
 * How long each Podman command of a volume measure may take, for a retry and
 * for a screen. Measured: `du` of a volume of 160,000 files (4.3 GiB) takes up
 * to 2.7 s on a host with a load of 26 on 12 processors.
 */
export const MEASURE_LIMIT_MS = 20_000

// The env of a Podman command that must not get the env of the service, such
// as an attached `podman exec` or a profile build: what rootless Podman reads
// to find its runtime and its storage. `podman exec` passes no variable of its
// own env into the container, and a build passes none with --http-proxy=false.
const PODMAN_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "CONTAINERS_CONF",
  "CONTAINERS_STORAGE_CONF",
  "DBUS_SESSION_BUS_ADDRESS",
]

export function podmanEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const name of PODMAN_ENV) {
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  return env
}

export type PodmanResult = {
  exitCode: number
  stdout: Uint8Array
  stderr: string
}

export async function runPodman(
  binary: string,
  args: string[],
  { stdin, timeLimitMs }: { stdin?: Uint8Array; timeLimitMs?: number } = {},
): Promise<PodmanResult> {
  const child = Bun.spawn([binary, ...args], {
    // The monitor of an exec writes the file `oom` into this folder when
    // the kernel kills a command for memory.
    cwd: tmpdir(),
    stdin: stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    // A process group of its own, so a kill at the time limit takes all of
    // the command.
    detached: timeLimitMs !== undefined,
  })
  const ended = Promise.all([
    new Response(child.stdout).bytes(),
    new Response(child.stderr).text(),
    child.exited,
  ]).then(([stdout, stderr, exitCode]) => ({ exitCode, stdout, stderr }))
  if (timeLimitMs === undefined) return ended

  const late = Promise.withResolvers<never>()
  const timer = setTimeout(() => {
    // `podman unshare` runs its command in a child. A kill of Podman alone
    // leaves that child, and the child holds the pipes open.
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      // The whole group has ended already.
    }
    // A process that the kernel cannot kill yet must not hold the reader.
    late.reject(
      new SandboxError(
        "no_answer",
        `podman ${args[0]} did not answer in ${timeLimitMs / 1000}s, so it was killed.`,
      ),
    )
  }, timeLimitMs)
  try {
    return await Promise.race([ended, late.promise])
  } finally {
    clearTimeout(timer)
  }
}
