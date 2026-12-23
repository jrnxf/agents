// The driver starts Claude Code in a scope only when canStartScope() says
// so. `systemd-run --user` reaches the user manager on its private socket,
// not on the D-Bus session bus. A check of the wrong socket turns the scope
// off with no word on a host with no session bus (no dbus-user-session), or
// says yes where `systemd-run` then fails the turn.

import { expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { canStartScope } from "./scope"

const runtime =
  process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`
const runsHere =
  process.platform === "linux" &&
  existsSync(join(runtime, "bus")) &&
  canStartScope()

/** canStartScope() with a runtime folder that links only `parts`. */
function canStartWith(parts: string[][]): boolean {
  const dir = mkdtempSync(join(tmpdir(), "scope-runtime-"))
  const saved = process.env.XDG_RUNTIME_DIR
  try {
    for (const part of parts) {
      mkdirSync(join(dir, ...part.slice(0, -1)), { recursive: true })
      symlinkSync(join(runtime, ...part), join(dir, ...part))
    }
    process.env.XDG_RUNTIME_DIR = dir
    return canStartScope()
  } finally {
    if (saved === undefined) delete process.env.XDG_RUNTIME_DIR
    else process.env.XDG_RUNTIME_DIR = saved
    rmSync(dir, { recursive: true, force: true })
  }
}

// Bug: a host with no dbus-user-session had no `bus`, so the scope was
// silently off.
test.skipIf(!runsHere)(
  "a host with no session bus starts Claude Code in a scope",
  () => {
    expect(canStartWith([["systemd", "private"]])).toBe(true)
    expect(canStartWith([["bus"]])).toBe(false)
  },
)
