// The sandbox of a run as one rootless Podman container (M4 6.1, 6.2). This
// is the only module that starts Podman (the lint rule in eslint.config.js).
//
// The container has no network, no capability, no new privileges, a
// read-only image, one volume at /work and a tmpfs at /tmp. It runs as uid
// 1000, not root. Memory has no swap, and processors and processes have a
// cgroup limit. Nothing of the host passes into it: no env, no host path,
// no proxy setting.
//
// Bytes move in and out through standard input and output of an exec, never
// through a host path. A command runs detached in the container, with a
// record under /work/logs/<callId>: its output, the process id of its
// wrapper, and at the end its exit code. So a command does not belong to
// the service process (M4 6.5).

import { posix } from "node:path"

import {
  SandboxError,
  sandboxName,
  SANDBOX_PREFIX,
  type CommandStatus,
  type Sandbox,
  type SandboxEntry,
  type SandboxSpec,
} from "./types"

/** The volume label that keeps the image, for a copy after the container is gone. */
const IMAGE_LABEL = "agents.image"

const WORK = "/work"
const LOGS = `${WORK}/logs`

// uid 1000 with no name from the host: by default Podman copies the name of
// the host account into /etc/passwd of the container.
const USER = "1000:1000"
const PASSWD_ENTRY = "agent:*:1000:1000:agent:/tmp:/bin/sh"

/** The isolation flags of every container this module starts (M4 6.1). */
const ISOLATION = [
  "--network=none",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  `--user=${USER}`,
  `--passwd-entry=${PASSWD_ENTRY}`,
  "--read-only",
  "--read-only-tmpfs=false",
  "--tmpfs=/tmp:rw,mode=1777",
  // Podman passes the proxy variables of its own env by default.
  "--http-proxy=false",
  "--pull=never",
]

// A call id becomes a folder name in the container.
const CALL_ID = /^[A-Za-z0-9_-]{1,128}$/

// Starts one command detached and returns when its record is complete. The
// wrapper runs in its own session, so the exec ends at once and the command
// goes on. `timeout` puts the command in its own process group, which `kill`
// stops as a whole. The wrapper writes the exit code last, through a rename,
// so a reader never sees half of it. The start time of the wrapper tells a
// live process from a new one with the same id after a restart.
const EXEC_SCRIPT = `
set -eu
d="$1"
mkdir -p "$d"
rm -f "$d/exit" "$d/cmd.pid"
: > "$d/output"
setsid sh -c '
  d="$1"
  timeout -s KILL "$2" sh -c "$3" > "$d/output" 2>&1 < /dev/null &
  echo "$!" > "$d/cmd.pid"
  wait "$!" && code=0 || code=$?
  echo "$code" > "$d/exit.tmp"
  mv "$d/exit.tmp" "$d/exit"
' sh "$d" "$2" "$3" > /dev/null 2>&1 < /dev/null &
echo "$!" > "$d/pid"
cut -d' ' -f22 "/proc/$!/stat" > "$d/start" 2> /dev/null || :
i=0
while [ ! -s "$d/cmd.pid" ] && [ ! -e "$d/exit" ] && [ "$i" -lt 1000 ]; do
  sleep 0.01
  i=$((i + 1))
done
`

// A shell function: is the wrapper of the record in $1 alive?
const ALIVE = `
alive() {
  [ -s "$1/pid" ] && [ -s "$1/start" ] || return 1
  p=$(cat "$1/pid")
  [ -r "/proc/$p/stat" ] || return 1
  [ "$(cut -d' ' -f22 "/proc/$p/stat" 2> /dev/null)" = "$(cat "$1/start")" ]
}
`

// Prints one line with the state, then the output.
const STATUS_SCRIPT = `${ALIVE}
d="$1"
if [ ! -d "$d" ]; then echo none; exit 0; fi
if [ -s "$d/exit" ]; then echo "ended $(cat "$d/exit")"
elif alive "$d"; then echo running
else echo lost
fi
cat "$d/output" 2> /dev/null || :
`

// Stops the command of each record in the arguments, or of every record
// with no argument. Then it waits for each exit code, so a status after a
// kill reads the end.
const KILL_SCRIPT = `${ALIVE}
[ "$#" -gt 0 ] || set -- ${LOGS}/*
killed=""
for d in "$@"; do
  [ -d "$d" ] || continue
  [ -e "$d/exit" ] && continue
  alive "$d" || continue
  kill -s KILL -- "-$(cat "$d/cmd.pid")" 2> /dev/null || :
  killed="$killed $d"
done
for d in $killed; do
  i=0
  while [ ! -e "$d/exit" ] && [ "$i" -lt 500 ]; do
    sleep 0.01
    i=$((i + 1))
  done
done
`

// Exit 44: no such file.
const READ_SCRIPT = `[ -f "$1" ] || exit 44
exec cat -- "$1"`

const WRITE_SCRIPT = `set -eu
mkdir -p -- "$(dirname -- "$1")"
cat > "$1.tmp.$$"
mv -f -- "$1.tmp.$$" "$1"`

type Result = { exitCode: number; stdout: Uint8Array; stderr: string }

export type PodmanSandboxOptions = {
  /** The Podman binary. Default: `podman` on PATH. */
  binary?: string
}

export function createPodmanSandbox(
  options: PodmanSandboxOptions = {}
): Sandbox {
  const binary = options.binary ?? "podman"

  async function podman(args: string[], stdin?: Uint8Array): Promise<Result> {
    const child = Bun.spawn([binary, ...args], {
      stdin: stdin ?? "ignore",
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).bytes(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { exitCode, stdout, stderr }
  }

  function fail(runId: string, what: string, result: Result): never {
    const stderr = result.stderr.trim()
    if (/no such (container|volume)/i.test(stderr)) {
      throw new SandboxError("no_sandbox", `No sandbox for run ${runId}.`)
    }
    if (/state improper|is not running/i.test(stderr)) {
      throw new SandboxError(
        "stopped",
        `The sandbox of run ${runId} is stopped.`
      )
    }
    throw new Error(
      `podman ${what} for run ${runId} failed (${result.exitCode}): ${stderr}`
    )
  }

  async function ok(runId: string, args: string[], stdin?: Uint8Array) {
    const result = await podman(args, stdin)
    if (result.exitCode !== 0) fail(runId, args[0] ?? "", result)
    return result
  }

  async function exists(kind: "container" | "volume", name: string) {
    return (await podman([kind, "exists", name])).exitCode === 0
  }

  /**
   * Throws when the image is not on the machine. No call pulls one, so the
   * message gives the command that builds it (M4 7).
   */
  async function requireImage(runId: string, image: string) {
    const result = await podman(["image", "exists", image])
    if (result.exitCode === 1) {
      throw new SandboxError(
        "no_image",
        `The sandbox image ${image} is not on this machine. Build it with: bun run sandbox:build`
      )
    }
    if (result.exitCode !== 0) fail(runId, "image exists", result)
  }

  async function running(name: string): Promise<boolean> {
    const result = await podman([
      "container",
      "inspect",
      "--format",
      "{{.State.Running}}",
      name,
    ])
    return result.exitCode === 0 && result.stdout.length > 0
      ? new TextDecoder().decode(result.stdout).trim() === "true"
      : false
  }

  async function volumeImage(runId: string): Promise<string> {
    const result = await ok(runId, [
      "volume",
      "inspect",
      "--format",
      `{{index .Labels "${IMAGE_LABEL}"}}`,
      sandboxName(runId),
    ])
    const image = new TextDecoder().decode(result.stdout).trim()
    if (!image) {
      throw new Error(`The volume of run ${runId} has no image label.`)
    }
    return image
  }

  /** Runs a script in the live container of a run. */
  function inside(
    runId: string,
    script: string,
    args: string[],
    stdin?: Uint8Array
  ): Promise<Result> {
    return podman(
      [
        "exec",
        ...(stdin ? ["--interactive"] : []),
        sandboxName(runId),
        "sh",
        "-c",
        script,
        "sh",
        ...args,
      ],
      stdin
    )
  }

  /**
   * Runs a script in a throwaway container on the volume of a run, for a
   * read when the container of the run is not running, and for a copy.
   */
  async function onVolume(
    runId: string,
    mounts: string[],
    script: string,
    args: string[]
  ): Promise<Result> {
    const image = await volumeImage(runId)
    return podman([
      "run",
      "--rm",
      ...ISOLATION,
      ...mounts.flatMap((mount) => ["--volume", mount]),
      image,
      "sh",
      "-c",
      script,
      "sh",
      ...args,
    ])
  }

  function record(callId: string): string {
    if (!CALL_ID.test(callId)) {
      throw new Error(`The call id ${JSON.stringify(callId)} is not valid.`)
    }
    return `${LOGS}/${callId}`
  }

  function parseStatus(stdout: Uint8Array): CommandStatus {
    const text = new TextDecoder().decode(stdout)
    const newline = text.indexOf("\n")
    const head = newline === -1 ? text : text.slice(0, newline)
    const output = newline === -1 ? "" : text.slice(newline + 1)
    if (head === "none") return { state: "none" }
    if (head === "running") return { state: "running", output }
    if (head === "lost") return { state: "lost", output }
    const ended = /^ended (\d+)$/.exec(head)
    if (ended) return { state: "ended", exitCode: Number(ended[1]), output }
    throw new Error(`The status script printed ${JSON.stringify(head)}.`)
  }

  return {
    async create(runId, spec: SandboxSpec) {
      const name = sandboxName(runId)
      if (await exists("container", name)) {
        throw new SandboxError("exists", `Run ${runId} has a sandbox.`)
      }
      // Before the volume, so a run with no image leaves nothing behind.
      await requireImage(runId, spec.image)
      // A volume with no container is the copy of a retry: the container
      // goes on it.
      if (!(await exists("volume", name))) {
        await ok(runId, [
          "volume",
          "create",
          "--label",
          `${IMAGE_LABEL}=${spec.image}`,
          name,
        ])
      }
      const { memoryMb, cpus, pids } = spec.limits
      await ok(runId, [
        "run",
        "--detach",
        `--name=${name}`,
        // A reaper as process 1: a detached command outlives its exec and
        // must not stay a zombie that counts against the process limit.
        "--init",
        ...ISOLATION,
        `--memory=${memoryMb}m`,
        `--memory-swap=${memoryMb}m`,
        `--cpus=${cpus}`,
        `--pids-limit=${pids}`,
        `--volume=${name}:${WORK}`,
        `--workdir=${WORK}`,
        spec.image,
        "sleep",
        "infinity",
      ])
    },

    async start(runId) {
      await ok(runId, ["start", sandboxName(runId)])
    },

    async stop(runId) {
      await ok(runId, ["stop", "--time=2", sandboxName(runId)])
    },

    async exec(runId, callId, command, limits) {
      const result = await inside(runId, EXEC_SCRIPT, [
        record(callId),
        String(limits.timeoutSeconds),
        command,
      ])
      if (result.exitCode !== 0) fail(runId, "exec", result)
    },

    async status(runId, callId) {
      const name = sandboxName(runId)
      const dir = record(callId)
      if (await running(name)) {
        const result = await inside(runId, STATUS_SCRIPT, [dir])
        if (result.exitCode === 0) return parseStatus(result.stdout)
      }
      // No live container: the volume holds the record, and no command of
      // it runs.
      const result = await onVolume(
        runId,
        [`${name}:${WORK}:ro`],
        STATUS_SCRIPT,
        [dir]
      )
      if (result.exitCode !== 0) fail(runId, "status", result)
      return parseStatus(result.stdout)
    },

    async kill(runId, callId) {
      const dirs = callId === undefined ? [] : [record(callId)]
      const result = await inside(runId, KILL_SCRIPT, dirs)
      if (result.exitCode !== 0) fail(runId, "kill", result)
    },

    async readFile(runId, path) {
      const result = await inside(runId, READ_SCRIPT, [inVolume(path)])
      if (result.exitCode === 44) return undefined
      if (result.exitCode !== 0) fail(runId, "read", result)
      return result.stdout
    },

    async writeFile(runId, path, bytes) {
      const result = await inside(runId, WRITE_SCRIPT, [inVolume(path)], bytes)
      if (result.exitCode !== 0) fail(runId, "write", result)
    },

    async copyVolume(fromRunId, toRunId) {
      const from = sandboxName(fromRunId)
      const to = sandboxName(toRunId)
      const image = await volumeImage(fromRunId)
      if (await exists("volume", to)) {
        throw new SandboxError("exists", `Run ${toRunId} has a sandbox.`)
      }
      await ok(toRunId, [
        "volume",
        "create",
        "--label",
        `${IMAGE_LABEL}=${image}`,
        to,
      ])
      // The new volume is empty, so Podman gives it to the user of the
      // container at the first mount.
      const result = await onVolume(
        fromRunId,
        [`${from}:/from:ro`, `${to}:${WORK}`],
        `cp -a /from/. ${WORK}/`,
        []
      )
      if (result.exitCode !== 0) {
        await podman(["volume", "rm", "--force", to])
        fail(fromRunId, "copy", result)
      }
    },

    async remove(runId) {
      const name = sandboxName(runId)
      const container = await podman([
        "rm",
        "--force",
        "--ignore",
        "--time=0",
        name,
      ])
      if (container.exitCode !== 0) fail(runId, "rm", container)
      if (await exists("volume", name)) {
        await ok(runId, ["volume", "rm", "--force", name])
      }
    },

    async list() {
      const [containers, volumes] = await Promise.all([
        podman([
          "ps",
          "--all",
          "--filter",
          `name=^${SANDBOX_PREFIX}`,
          "--format",
          "json",
        ]),
        podman([
          "volume",
          "ls",
          "--filter",
          `name=^${SANDBOX_PREFIX}`,
          "--format",
          "json",
        ]),
      ])
      for (const result of [containers, volumes]) {
        if (result.exitCode !== 0) {
          throw new Error(`podman list failed: ${result.stderr.trim()}`)
        }
      }
      const entries: SandboxEntry[] = []
      const decode = (bytes: Uint8Array) =>
        JSON.parse(new TextDecoder().decode(bytes) || "[]") as unknown[]
      for (const item of decode(containers.stdout) as {
        Names: string[]
        Created: number
      }[]) {
        const name = item.Names[0] ?? ""
        if (!name.startsWith(SANDBOX_PREFIX)) continue
        entries.push({
          kind: "container",
          runId: name.slice(SANDBOX_PREFIX.length),
          createdAt: new Date(item.Created * 1000),
        })
      }
      for (const item of decode(volumes.stdout) as {
        Name: string
        CreatedAt: string
      }[]) {
        if (!item.Name.startsWith(SANDBOX_PREFIX)) continue
        entries.push({
          kind: "volume",
          runId: item.Name.slice(SANDBOX_PREFIX.length),
          createdAt: new Date(item.CreatedAt),
        })
      }
      return entries
    },
  }
}

/**
 * The absolute path of a file in the volume. A relative path starts at
 * /work. A path outside /work is refused: the image is read-only, and /tmp
 * does not live past a restart.
 */
function inVolume(path: string): string {
  const absolute = posix.resolve(WORK, path)
  if (!absolute.startsWith(`${WORK}/`)) {
    throw new Error(`The path ${JSON.stringify(path)} is outside ${WORK}.`)
  }
  return absolute
}
