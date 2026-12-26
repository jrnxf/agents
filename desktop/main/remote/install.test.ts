// The install and remove scripts, run with sh in a temp home, with a fake
// curl that serves a release. The bugs: a swapped binary runs as the owner,
// a Raspberry Pi downloads the x64 binary, and a remove deletes the threads
// of the host.

import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  assetOf,
  installScript,
  parseProbe,
  parseScript,
  REMOTE_FOLDER,
  REMOVE_SCRIPT,
  STOP_SCRIPT,
} from "./install"

const VERSION = "0.1.0-pre.99"
const ASSET = "tiller-runner-linux-arm64"

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true })
})

/** A fake runner: it notes each run, and prints the line of `start` or `stop`. */
const RUNNER = `#!/bin/sh
printf '%s\\n' "$*" >> "$HOME/ran"
case "$1" in
  start)
    # A runner of another folder that keeps serving names its binary.
    if [ -f "$HOME/other" ]; then
      printf '%s\\n' '{"ok":true,"action":"start","status":"up","managed":"other","started":false,"binary":null,"socket":"/s","id":"r1","build":"b"}'
    elif [ -f "$HOME/down" ]; then
      printf '%s\\n' '{"ok":true,"action":"start","status":"down","reason":"exited","error":"The runner exited."}'
    elif [ -f "$HOME/serving" ]; then
      printf '{"ok":true,"action":"start","status":"up","managed":"plain","started":false,"stale":true,"binary":"%s","socket":"/s","id":"r1","build":"b"}\\n' "$(cat "$HOME/serving")"
    else
      printf '%s\\n' '{"ok":true,"action":"start","status":"up","managed":"plain","started":true,"socket":"/s","id":"r1","build":"b"}'
    fi ;;
  stop) printf '%s\\n' '{"ok":true,"action":"stop","status":"down","stopped":true}' ;;
esac
`

/** A fake curl that serves the files of `release`, and 404 for others. */
const CURL = `#!/bin/sh
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -w|--proto) shift ;;
    -*) ;;
    *) url="$1" ;;
  esac
  shift
done
file="$RELEASE/\${url##*/}"
case "$url" in "https://github.com/jrnxf/tiller/releases/download/v"*/*) ;; *) file=/nonexistent ;; esac
if [ -f "$file" ]; then cp "$file" "$out"; printf 200; else printf 404; fi
`

function setup(options: { sum: "good" | "bad" | "none" }) {
  const root = mkdtempSync(join(tmpdir(), "install-"))
  folders.push(root)
  const home = join(root, "home")
  const bin = join(root, "bin")
  const release = join(root, "release")
  for (const folder of [home, bin, release]) mkdirSync(folder)
  writeFileSync(join(bin, "curl"), CURL, { mode: 0o755 })
  if (options.sum !== "none") {
    writeFileSync(join(release, ASSET), RUNNER)
    const hash = createHash("sha256")
      .update(options.sum === "good" ? RUNNER : `${RUNNER}# swapped\n`)
      .digest("hex")
    writeFileSync(
      join(release, "SHA256SUMS"),
      `${"0".repeat(64)}  tiller-runner-linux-x64\n${hash}  ${ASSET}\n`,
    )
  }
  const sum = Bun.which("sha256sum") === null ? "shasum" : "sha256sum"
  const run = (script: string) => {
    const result = Bun.spawnSync(["sh", "-s"], {
      stdin: new TextEncoder().encode(script),
      env: {
        HOME: home,
        RELEASE: release,
        PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      },
    })
    return { status: result.exitCode, stdout: result.stdout.toString() }
  }
  const install = (version = VERSION) =>
    run(installScript({ version, asset: ASSET, download: "curl", sum }))
  const binary = join(home, REMOTE_FOLDER, "versions", VERSION, "tiller-runner")
  return { home, run, install, binary }
}

test("a download that matches SHA256SUMS is kept with mode 700 and started, and the next install keeps it", () => {
  const { home, install, binary } = setup({ sum: "good" })
  const first = install()
  expect(first.status).toBe(0)
  expect(parseScript(first.stdout).start).toMatchObject({
    status: "up",
    id: "r1",
  })
  // The refusal of a runner older than the store parses, with its version.
  const newer = {
    ok: true,
    action: "start",
    status: "down",
    reason: "newer",
    version: "0.1.0-pre.100",
    error: "A newer runner (0.1.0-pre.100) already updated the store.",
  } as const
  expect(parseScript(JSON.stringify(newer)).start).toEqual(newer)
  expect(statSync(binary).mode & 0o777).toBe(0o700)
  // A file that passes the check is not downloaded again.
  const before = statSync(binary).mtimeMs
  expect(install().status).toBe(0)
  expect(statSync(binary).mtimeMs).toBe(before)
  expect(existsSync(join(home, "ran"))).toBe(true)
})

test("each install keeps every old runner version on the host", async () => {
  const { home, install } = setup({ sum: "good" })
  const versions = join(home, REMOTE_FOLDER, "versions")
  const folders = () => readdirSync(versions).toSorted()
  // The time of each install, so the order does not hang on the clock.
  const installAt = (version: string, at: number) => {
    expect(install(version).status).toBe(0)
    utimesSync(join(versions, version), at, at)
  }
  installAt("0.1.0-pre.1", 1000)
  installAt("0.1.0-pre.2", 2000)
  installAt("0.1.0-pre.3", 3000)
  // The new version, and the one before it for a step back.
  expect(folders()).toEqual(["0.1.0-pre.2", "0.1.0-pre.3"])

  // A step back keeps the version that it steps back from.
  installAt("0.1.0-pre.2", 4000)
  expect(folders()).toEqual(["0.1.0-pre.2", "0.1.0-pre.3"])

  // An older runner that keeps serving keeps its folder.
  installAt("0.1.0-pre.1", 5000)
  writeFileSync(
    join(home, "serving"),
    join(versions, "0.1.0-pre.1", "tiller-runner"),
  )
  installAt("0.1.0-pre.4", 6000)
  installAt("0.1.0-pre.5", 7000)
  expect(folders()).toEqual(["0.1.0-pre.1", "0.1.0-pre.4", "0.1.0-pre.5"])
  rmSync(join(home, "serving"))

  // A start that does not come up removes nothing.
  writeFileSync(join(home, "down"), "")
  installAt("0.1.0-pre.6", 8000)
  expect(folders()).toEqual([
    "0.1.0-pre.1",
    "0.1.0-pre.4",
    "0.1.0-pre.5",
    "0.1.0-pre.6",
  ])
  rmSync(join(home, "down"))

  // The folder of a failed install holds no binary, so it is not the one
  // before.
  mkdirSync(join(versions, "0.1.0-pre.20"))
  utimesSync(join(versions, "0.1.0-pre.20"), 9000, 9000)
  installAt("0.1.0-pre.7", 10_000)
  expect(folders()).toEqual(["0.1.0-pre.6", "0.1.0-pre.7"])

  // A runner whose binary the start line does not name may run from any
  // folder, so nothing goes.
  writeFileSync(join(home, "other"), "")
  installAt("0.1.0-pre.8", 11_000)
  expect(folders()).toEqual(["0.1.0-pre.6", "0.1.0-pre.7", "0.1.0-pre.8"])
  rmSync(join(home, "other"))

  // On Linux, a process that runs the binary of a folder keeps it. CI runs
  // this part.
  if (process.platform !== "linux") return
  const old = join(versions, "0.1.0-pre.1", "tiller-runner")
  mkdirSync(join(old, ".."))
  // A copy of bun, as the sleep of the CI image is a multicall coreutils
  // that refuses to run under another name.
  copyFileSync(process.execPath, old)
  chmodSync(old, 0o700)
  utimesSync(join(old, ".."), 500, 500)
  const child = Bun.spawn([old, "-e", "setTimeout(() => {}, 30_000)"])
  try {
    await Bun.sleep(100)
    expect(child.exitCode).toBeNull()
    installAt("0.1.0-pre.9", 12_000)
    expect(folders()).toEqual(["0.1.0-pre.1", "0.1.0-pre.8", "0.1.0-pre.9"])
  } finally {
    child.kill()
    await child.exited
  }
})

test("a download that does not match SHA256SUMS is removed and never runs", () => {
  const { home, install, binary } = setup({ sum: "bad" })
  const result = install()
  expect(result.status).toBe(3)
  expect(parseScript(result.stdout)).toMatchObject({
    fail: { kind: "checksum" },
    start: null,
  })
  expect(existsSync(binary)).toBe(false)
  expect(existsSync(`${binary}.part`)).toBe(false)
  expect(existsSync(join(home, "ran"))).toBe(false)
})

test("a release with no runner gives no-release", () => {
  const { install } = setup({ sum: "none" })
  expect(parseScript(install().stdout).fail?.kind).toBe("no-release")
})

test("each machine gets the asset of its system, or a clear refusal", () => {
  expect(assetOf({ os: "Linux", cpu: "x86_64", libc: "glibc" })).toEqual({
    asset: "tiller-runner-linux-x64",
  })
  // A Raspberry Pi or an ARM server.
  expect(assetOf({ os: "Linux", cpu: "aarch64", libc: "glibc" })).toEqual({
    asset: "tiller-runner-linux-arm64",
  })
  expect(assetOf({ os: "Darwin", cpu: "arm64", libc: null })).toEqual({
    asset: "tiller-runner-darwin-arm64",
  })
  for (const probe of [
    { os: "Darwin", cpu: "x86_64", libc: null },
    { os: "Linux", cpu: "x86_64", libc: "musl" as const },
    { os: "Linux", cpu: "armv7l", libc: "glibc" as const },
    { os: "FreeBSD", cpu: "amd64", libc: null },
  ]) {
    expect("refused" in assetOf(probe)).toBe(true)
  }
})

test("remove stops the runner and deletes the binaries, and the store of the host stays", () => {
  const { home, run, install } = setup({ sum: "good" })
  expect(install().status).toBe(0)
  // The data folder of runner spec 5.2, with the store of the threads.
  const store = join(home, ".local", "share", "agents", "runner", "store.db")
  mkdirSync(join(store, ".."), { recursive: true })
  writeFileSync(store, "threads")
  const result = run(REMOVE_SCRIPT)
  expect(result.status).toBe(0)
  expect(result.stdout).toContain("stopped")
  expect(existsSync(join(home, REMOTE_FOLDER))).toBe(false)
  expect(existsSync(store)).toBe(true)
})

/** A fake runner of `version` whose stop prints `stop`. */
function versionRunner(home: string, version: string, stop: object) {
  const folder = join(home, REMOTE_FOLDER, "versions", version)
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, "tiller-runner"),
    `#!/bin/sh\nprintf '%s %s\\n' ${version} "$*" >> "$HOME/ran"\nprintf '%s\\n' '${JSON.stringify(stop)}'\n`,
    { mode: 0o755 },
  )
}

const OTHER_BINARY = {
  ok: false,
  action: "stop",
  reason: "other-binary",
  binary: "/old/tiller-runner",
  error: "The process with pid 7 runs another binary than this command.",
}

test("a remove from a newer app stops the runner of an older version, and a runner that no version stops keeps its binaries", () => {
  const { home, run } = setup({ sum: "none" })
  // The newer version tries first: the glob puts pre.10 before pre.9.
  versionRunner(home, "0.1.0-pre.10", OTHER_BINARY)
  versionRunner(home, "0.1.0-pre.9", {
    ok: true,
    action: "stop",
    status: "down",
    stopped: true,
  })
  const removed = run(REMOVE_SCRIPT)
  expect(removed.status).toBe(0)
  expect(removed.stdout).toBe("stopped\nremoved\n")
  expect(existsSync(join(home, REMOTE_FOLDER))).toBe(false)
  expect(readFileSync(join(home, "ran"), "utf8")).toBe(
    "0.1.0-pre.10 stop --json\n0.1.0-pre.9 stop --json\n",
  )

  versionRunner(home, "0.1.0-pre.10", OTHER_BINARY)
  versionRunner(home, "0.1.0-pre.9", OTHER_BINARY)
  for (const script of [REMOVE_SCRIPT, STOP_SCRIPT]) {
    const failed = run(script)
    expect(failed.status).toBe(3)
    expect(failed.stdout).toStartWith("fail stop ")
    expect(failed.stdout).not.toContain("removed")
  }
  expect(existsSync(join(home, REMOTE_FOLDER, "versions", "0.1.0-pre.9"))).toBe(
    true,
  )
})

// A runner that serves with no run file answers `managed: "other"` to every
// stop. A remove that went on would delete the binaries under a live runner,
// and the card would say "Runner removed" while it still serves.
test("a runner that no version started stops the remove, and its binaries stay", () => {
  const { home, run } = setup({ sum: "none" })
  versionRunner(home, "0.1.0-pre.9", {
    ok: false,
    action: "stop",
    managed: "other",
    error: "A runner that `start` did not start serves this data folder.",
  })
  for (const script of [REMOVE_SCRIPT, STOP_SCRIPT]) {
    const failed = run(script)
    expect(failed.status).toBe(3)
    expect(failed.stdout).toStartWith(
      "fail stop A runner that this app did not start",
    )
    expect(failed.stdout).not.toContain("removed")
  }
  expect(
    existsSync(
      join(home, REMOTE_FOLDER, "versions", "0.1.0-pre.9", "tiller-runner"),
    ),
  ).toBe(true)
})

// Measured in podman with systemd 257 and sshd with UsePAM yes: the runner
// stays in the session scope of the ssh login, so KillUserProcesses=yes ends
// it at logout whether linger is on or off.
test("a Linux host that ends the processes of a session at logout stops the runner, also with linger on", () => {
  expect(
    parseProbe("uname Linux x86_64\nkill b true\nlinger yes\n")?.stopsAtLogout,
  ).toBe(true)
  expect(
    parseProbe("uname Linux x86_64\nkill b false\nlinger no\n")?.stopsAtLogout,
  ).toBe(false)
})
