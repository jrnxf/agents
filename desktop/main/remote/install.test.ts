// The install and remove scripts, run with sh in a temp home, with a fake
// curl that serves a release. The bugs: a swapped binary runs as the owner,
// a Raspberry Pi downloads the x64 binary, and a remove deletes the threads
// of the host.

import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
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
  start) printf '%s\\n' '{"ok":true,"action":"start","status":"up","managed":"plain","started":true,"socket":"/s","id":"r1","build":"b"}' ;;
  stop) printf '%s\\n' '{"ok":true,"action":"stop","status":"down","stopped":true}' ;;
  serve) while :; do sleep 1; done ;;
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

// Bug: each install keeps every old runner version on the host (desktop
// shell issue 23), about 200MB each.
test("an install keeps the new runner version and the one before, and a folder whose runner still runs", async () => {
  const { home, install } = setup({ sum: "good" })
  const versions = join(home, REMOTE_FOLDER, "versions")
  const folders = () => readdirSync(versions).toSorted()
  // Each install is 100s after the one before: the time of a folder is the
  // time of its last install.
  const installed = (version: string, age: number) => {
    expect(install(version).status).toBe(0)
    const at = Date.now() / 1000 - age
    utimesSync(join(versions, version), at, at)
  }
  installed("0.1.0-pre.1", 300)
  installed("0.1.0-pre.2", 200)
  installed("0.1.0-pre.3", 100)
  expect(folders()).toEqual(["0.1.0-pre.2", "0.1.0-pre.3"])

  // A runner of pre.2 still runs: its folder stays until it stops.
  const old = Bun.spawn(
    [join(versions, "0.1.0-pre.2", "tiller-runner"), "serve"],
    { env: { HOME: home }, stdout: "ignore", stderr: "ignore" },
  )
  try {
    // Waits for the process list to show it. The fake runner loops on
    // `sleep 1`, because an `exec sleep` would drop its path from the list.
    const path = join(versions, "0.1.0-pre.2", "tiller-runner")
    const deadline = performance.now() + 5000
    while (
      !Bun.spawnSync(["ps", "-eo", "args="]).stdout.toString().includes(path)
    ) {
      if (performance.now() > deadline) {
        throw new Error(`ps did not list ${path} within 5s`)
      }
      await Bun.sleep(10)
    }
    installed("0.1.0-pre.4", 50)
    expect(folders()).toEqual(["0.1.0-pre.2", "0.1.0-pre.3", "0.1.0-pre.4"])
  } finally {
    old.kill()
    await old.exited
  }
  installed("0.1.0-pre.4", 0)
  expect(folders()).toEqual(["0.1.0-pre.3", "0.1.0-pre.4"])
})

// A failed install leaves a folder with no binary, and another app may
// still download into a folder for minutes. Neither may count as the
// version before, or the last version that works goes.
test("a failed or running install removes the last runner version that works", () => {
  const { home, install } = setup({ sum: "good" })
  const versions = join(home, REMOTE_FOLDER, "versions")
  const folders = () => readdirSync(versions).toSorted()
  const age = (path: string, seconds: number) => {
    const at = Date.now() / 1000 - seconds
    utimesSync(path, at, at)
  }
  expect(install("0.1.0-pre.1").status).toBe(0)
  age(join(versions, "0.1.0-pre.1"), 400)
  expect(install("0.1.0-pre.2").status).toBe(0)
  age(join(versions, "0.1.0-pre.2"), 300)
  // pre.3 failed: no binary. pre.4 still downloads.
  const failed = join(versions, "0.1.0-pre.3")
  const fetching = join(versions, "0.1.0-pre.4")
  mkdirSync(failed)
  writeFileSync(join(failed, "SHA256SUMS"), "")
  age(failed, 200)
  mkdirSync(fetching)
  writeFileSync(join(fetching, "tiller-runner.part"), "")
  age(fetching, 100)

  expect(install("0.1.0-pre.5").status).toBe(0)
  expect(folders()).toEqual([
    "0.1.0-pre.2",
    "0.1.0-pre.3",
    "0.1.0-pre.4",
    "0.1.0-pre.5",
  ])

  // An hour later both are stale, and go.
  age(join(fetching, "tiller-runner.part"), 2 * 3600)
  age(fetching, 2 * 3600)
  age(failed, 2 * 3600)
  expect(install("0.1.0-pre.5").status).toBe(0)
  expect(folders()).toEqual(["0.1.0-pre.2", "0.1.0-pre.5"])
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
