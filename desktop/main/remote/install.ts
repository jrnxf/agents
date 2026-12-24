// The scripts that the app runs over SSH on a machine that it adds (desktop
// shell spec 5.26): the probe, the install and start, the start alone, and
// the remove. Each is fixed text with values that a check let through, and
// goes to `sh -s` on stdin, so no value of the window reaches a shell line.
//
// The runner binary lives in `~/.tiller/runner/versions/<version>/` on the
// remote. The store stays in the data folder of runner spec 5.2, so every
// version shares one store, and a remove keeps the threads of the host.

import { z } from "zod"

/** The release that holds the runner binaries and SHA256SUMS. */
export const RELEASES = "https://github.com/jrnxf/tiller/releases/download"

/** The folder of the runner binaries on the remote, under its home. */
export const REMOTE_FOLDER = ".tiller/runner"

/** The command of a script on the remote: a POSIX sh that reads stdin. */
export const SCRIPT_COMMAND = ["sh", "-s"] as const

export type Probe = {
  /** `uname -s`: such as "Linux" or "Darwin". */
  os: string
  /** `uname -m`: such as "x86_64", "aarch64" or "arm64". */
  cpu: string
  libc: "glibc" | "musl" | null
  download: "curl" | "wget" | null
  sum: "sha256sum" | "shasum" | null
  /** The agents that the login shell of the remote finds. */
  agents: string[]
  /** logind ends the processes of a session at logout, and linger is off. */
  stopsAtLogout: boolean
}

export const PROBE_SCRIPT = `set -u
printf 'uname %s\\n' "$(uname -sm)"
if command -v ldd >/dev/null 2>&1; then
  printf 'libc %s\\n' "$(ldd --version 2>&1 | head -n 1)"
fi
for tool in curl wget sha256sum shasum; do
  if command -v "$tool" >/dev/null 2>&1; then printf 'tool %s\\n' "$tool"; fi
done
for agent in claude codex; do
  if "\${SHELL:-/bin/sh}" -lc "command -v $agent" </dev/null >/dev/null 2>&1; then
    printf 'agent %s\\n' "$agent"
  fi
done
if [ "$(uname -s)" = Linux ]; then
  printf 'kill %s\\n' "$(busctl get-property org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager KillUserProcesses 2>/dev/null)"
  printf 'linger %s\\n' "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)"
fi
`

/** The probe from the lines of PROBE_SCRIPT, or null when it has no uname. */
export function parseProbe(text: string): Probe | null {
  let os: string | null = null
  let cpu: string | null = null
  let libc: Probe["libc"] = null
  const tools = new Set<string>()
  const agents: string[] = []
  let kill = false
  let linger = false
  for (const line of text.split("\n")) {
    const space = line.indexOf(" ")
    if (space < 0) continue
    const key = line.slice(0, space)
    const value = line.slice(space + 1).trim()
    if (key === "uname") {
      const [system, machine] = value.split(/\s+/)
      os = system ?? null
      cpu = machine ?? null
    } else if (key === "libc") {
      libc = /musl/i.test(value)
        ? "musl"
        : /glibc|gnu libc/i.test(value)
          ? "glibc"
          : null
    } else if (key === "tool") {
      tools.add(value)
    } else if (key === "agent") {
      agents.push(value)
    } else if (key === "kill") {
      kill = value === "b true"
    } else if (key === "linger") {
      linger = value === "yes"
    }
  }
  if (os === null || cpu === null) return null
  return {
    os,
    cpu,
    libc,
    download: tools.has("curl") ? "curl" : tools.has("wget") ? "wget" : null,
    sum: tools.has("sha256sum")
      ? "sha256sum"
      : tools.has("shasum")
        ? "shasum"
        : null,
    agents,
    stopsAtLogout: os === "Linux" && kill && !linger,
  }
}

/**
 * The release asset for a machine, or the reason it has none. An Intel Mac
 * cannot run the arm64 binary, and no x64 one ships (runner spec 5.18).
 */
export function assetOf(
  probe: Pick<Probe, "os" | "cpu" | "libc">,
): { asset: string } | { refused: string } {
  if (probe.os === "Linux") {
    if (probe.libc === "musl") {
      return { refused: "This host uses musl libc. The runner needs glibc." }
    }
    if (probe.cpu === "x86_64" || probe.cpu === "amd64") {
      return { asset: "agents-runner-linux-x64" }
    }
    if (probe.cpu === "aarch64" || probe.cpu === "arm64") {
      return { asset: "agents-runner-linux-arm64" }
    }
  }
  if (probe.os === "Darwin") {
    if (probe.cpu === "arm64") return { asset: "agents-runner-darwin-arm64" }
    if (probe.cpu === "x86_64") {
      return {
        refused: "An Intel Mac cannot run the runner. It needs Apple silicon.",
      }
    }
  }
  return { refused: `No runner exists for ${probe.os} on ${probe.cpu}.` }
}

/** What the scripts need of a probe, beside the asset. */
export function missingTool(probe: Probe): string | null {
  if (probe.download === null) return "The host has no curl and no wget."
  if (probe.sum === null) return "The host has no sha256sum and no shasum."
  return null
}

const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/
const ASSET = /^agents-runner-[a-z0-9-]+$/

/** A quoted value for sh. The checks let only safe characters through. */
function quoted(value: string, pattern: RegExp): string {
  if (!pattern.test(value))
    throw new Error(`The value ${value} has a wrong shape.`)
  return `'${value}'`
}

function binaryOf(version: string): string {
  return `"$HOME/${REMOTE_FOLDER}/versions/"${quoted(version, VERSION)}"/agents-runner"`
}

/**
 * Downloads the binary of `version` and SHA256SUMS, checks the line of the
 * asset, sets mode 700, puts it in place, then runs `start --json`. A file
 * that passes the check is not downloaded again. Lines of the form
 * `step <name>` and `fail <kind> <text>` tell the app where it is. The last
 * line is the JSON line of `start`.
 */
export function installScript(options: {
  version: string
  asset: string
  download: "curl" | "wget"
  sum: "sha256sum" | "shasum"
}): string {
  const version = quoted(options.version, VERSION)
  const asset = quoted(options.asset, ASSET)
  const sum = options.sum === "sha256sum" ? "sha256sum -c" : "shasum -a 256 -c"
  const fetch =
    options.download === "curl"
      ? `code=$(curl -sSL --proto '=https' -o "$2" -w '%{http_code}' "$1" 2>"$DIR/fetch.err") || code=000
  [ "$code" = 200 ] && return 0
  [ "$code" = 404 ] && return 4
  return 1`
      : `wget -q -S -O "$2" "$1" 2>"$DIR/fetch.err" && return 0
  grep -q ' 404' "$DIR/fetch.err" && return 4
  return 1`
  return `set -u
[ -n "\${HOME:-}" ] || { printf 'fail other HOME is not set.\\n'; exit 3; }
VERSION=${version}
ASSET=${asset}
BASE="${RELEASES}/v$VERSION"
DIR="$HOME/${REMOTE_FOLDER}/versions/$VERSION"
BIN="$DIR/agents-runner"
umask 077
mkdir -p "$DIR" || { printf 'fail other The folder %s cannot be made.\\n' "$DIR"; exit 3; }
fetch() {
  ${fetch}
}
fetch_or_fail() {
  fetch "$1" "$2"
  case $? in
    0) ;;
    4) printf 'fail no-release No release v%s holds %s.\\n' "$VERSION" "$3"; exit 3 ;;
    *) printf 'fail download %s\\n' "$(tail -n 1 "$DIR/fetch.err" 2>/dev/null || printf 'The download of %s failed.' "$3")"; exit 3 ;;
  esac
}
# Checks a file against the line of the asset in SHA256SUMS.
passes() {
  line=$(grep "  $ASSET\\$" "$DIR/SHA256SUMS" 2>/dev/null | head -n 1)
  [ -n "$line" ] || return 1
  printf '%s  %s\\n' "\${line%%  *}" "$1" > "$DIR/check.sum"
  (cd "$DIR" && ${sum} check.sum >/dev/null 2>&1)
}
printf 'step download\\n'
fetch_or_fail "$BASE/SHA256SUMS" "$DIR/SHA256SUMS" SHA256SUMS
if [ -x "$BIN" ] && passes agents-runner; then
  :
else
  rm -f "$DIR/agents-runner.part"
  fetch_or_fail "$BASE/$ASSET" "$DIR/agents-runner.part" "$ASSET"
  if ! passes agents-runner.part; then
    rm -f "$DIR/agents-runner.part"
    printf 'fail checksum The download of %s does not match SHA256SUMS, so it was removed.\\n' "$ASSET"
    exit 3
  fi
  chmod 700 "$DIR/agents-runner.part"
  mv -f "$DIR/agents-runner.part" "$BIN"
fi
rm -f "$DIR/check.sum" "$DIR/fetch.err"
printf 'step start\\n'
exec "$BIN" start --json
`
}

/** Runs `start --json` with the binary of `version`, as Reconnect does. */
export function startScript(version: string): string {
  const bin = binaryOf(version)
  return `set -u
[ -n "\${HOME:-}" ] || { printf 'fail other HOME is not set.\\n'; exit 3; }
if [ ! -x ${bin} ]; then
  printf 'fail missing The runner is not on the host.\\n'
  exit 3
fi
exec ${bin} start --json
`
}

/**
 * Stops the runner, then removes the runner binaries. A runner runs one
 * binary, and `stop` acts only on a runner of its own binary, so each
 * version tries. The data folder, with the store, stays.
 */
export const REMOVE_SCRIPT = `set -u
[ -n "\${HOME:-}" ] || { printf 'fail other HOME is not set.\\n'; exit 3; }
ROOT="$HOME/${REMOTE_FOLDER}"
for bin in "$ROOT"/versions/*/agents-runner; do
  [ -x "$bin" ] || continue
  line=$("$bin" stop --json 2>/dev/null)
  case "$line" in
    *'"stopped":true'*) printf 'stopped\\n' ;;
    *'"managed":"other"'*) printf 'other\\n' ;;
    *'"ok":false'*) printf 'fail stop %s\\n' "$line"; exit 3 ;;
  esac
done
rm -rf "$ROOT"
printf 'removed\\n'
`

/** Stops the runner and leaves its binaries, before the app forgets it. */
export const STOP_SCRIPT = `set -u
[ -n "\${HOME:-}" ] || exit 3
for bin in "$HOME/${REMOTE_FOLDER}"/versions/*/agents-runner; do
  [ -x "$bin" ] && "$bin" stop --json
done
exit 0
`

/** The JSON line of `agents-runner start --json` (runner spec 5.19). */
export const startLineSchema = z.discriminatedUnion("status", [
  z.object({
    ok: z.literal(true),
    action: z.literal("start"),
    status: z.literal("up"),
    managed: z.enum(["plain", "other"]),
    started: z.boolean(),
    socket: z.string(),
    id: z.string(),
    build: z.string().nullable(),
  }),
  z.object({
    ok: z.literal(true),
    action: z.literal("start"),
    status: z.literal("down"),
    reason: z.enum(["start-limit", "exited", "timeout"]),
    error: z.string(),
  }),
])

export type StartLine = z.infer<typeof startLineSchema>

/**
 * What a script printed: the steps it reached, the fail line, and the JSON
 * line of `start`.
 */
export type ScriptOutput = {
  fail: { kind: string; text: string } | null
  start: StartLine | null
  /** A JSON line of `start` with `ok: false`, or one with a wrong shape. */
  startError: string | null
}

export function parseScript(stdout: string): ScriptOutput {
  let fail: ScriptOutput["fail"] = null
  let start: StartLine | null = null
  let startError: string | null = null
  for (const raw of stdout.split("\n")) {
    const line = raw.trim()
    if (line.startsWith("fail ")) {
      const rest = line.slice(5)
      const space = rest.indexOf(" ")
      fail =
        space < 0
          ? { kind: rest, text: "" }
          : { kind: rest.slice(0, space), text: rest.slice(space + 1) }
    } else if (line.startsWith("{")) {
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        startError = `The runner printed a line that is not JSON: ${line}`
        continue
      }
      const parsed = startLineSchema.safeParse(value)
      if (parsed.success) {
        start = parsed.data
      } else {
        const error = z.object({ error: z.string() }).safeParse(value)
        startError = error.success
          ? error.data.error
          : `The runner printed a line of a wrong shape: ${line}`
      }
    }
  }
  return { fail, start, startError }
}
