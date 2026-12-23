// Who can write a path (runner spec 5.11): its mode bits, the group of the
// runner's user on Linux, and its ACL. The trust rule of `path.ts` reads it.
// The parse of the text of `getent` and `ls` is pure, so a test reads fixed
// text.
import { spawnSync } from "node:child_process"

import type { Stats } from "node:fs"

/** A path that the rule read, at its real path, with the facts of it. */
export type Seen = { path: string; stat: Stats }

/**
 * The rights of a macOS ACL entry that let a user change a file or a
 * folder, its ACL or its owner, or remove it.
 */
const ACL_WRITE = new Set([
  "write",
  "append",
  "add_file",
  "add_subdirectory",
  "delete",
  "delete_child",
  "writeattr",
  "writesecurity",
  "chown",
])

/**
 * The most paths, and the most bytes of paths, of one `ls` call. Each call
 * costs a process start, so a batch is large, but it stays far below the
 * size limit of the arguments (1 MiB on macOS).
 */
const LS_BATCH = 1000
const LS_BATCH_BYTES = 256 * 1024

/** The paths in batches of at most `LS_BATCH` paths and `LS_BATCH_BYTES` bytes. */
function batches(paths: readonly string[]): string[][] {
  const all: string[][] = []
  let batch: string[] = []
  let bytes = 0
  for (const path of paths) {
    const size = Buffer.byteLength(path) + 1
    if (
      batch.length === LS_BATCH ||
      (batch.length > 0 && bytes + size > LS_BATCH_BYTES)
    ) {
      all.push(batch)
      batch = []
      bytes = 0
    }
    batch.push(path)
    bytes += size
  }
  if (batch.length > 0) all.push(batch)
  return all
}

/** The time for which the rule keeps the read of the group (`privateGroup`). */
const GROUP_READ_MS = 60_000

/** The output of a command, or null when it fails. */
function output(command: string, args: string[]): string | null {
  try {
    const run = spawnSync(command, args, {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
      timeout: 10_000,
    })
    return run.status === 0 ? run.stdout : null
  } catch {
    return null
  }
}

let nameRead: string | undefined

/**
 * The login name of the runner's user, read from its uid once. Bun's
 * `userInfo()` reads `USER`, which the environment can set to any name.
 * Empty when the read fails, so no ACL entry counts as the owner's.
 */
function runnerName(): string {
  nameRead ??= output("/usr/bin/id", ["-un"])?.trim() ?? ""
  return nameRead
}

/**
 * True when the text of `getent group <gid>` and `getent passwd` shows a
 * private group of `user`: its name is the user's name, it lists no
 * members, and no other user has it as the first group. A shared first
 * group, such as `users`, holds other local users.
 */
export function groupIsPrivate(
  text: { group: string | null; passwd: string | null },
  user: string,
  gid: number,
): boolean {
  if (user === "" || text.group === null || text.passwd === null) return false
  const [name, , id, members] = text.group.trim().split(":")
  if (name !== user || id !== String(gid) || members !== "") return false
  return text.passwd.split("\n").every((line) => {
    const [login, , , first] = line.split(":")
    return line.trim() === "" || login === user || first !== String(gid)
  })
}

let groupRead: { value: boolean; at: number } | undefined

/**
 * True when the group of the runner's user on Linux is its private group
 * (`groupIsPrivate`). The rule reads it again after a minute, so a change
 * of the groups counts without a restart.
 */
export function privateGroup(): boolean {
  const now = Date.now()
  if (groupRead !== undefined && now - groupRead.at < GROUP_READ_MS) {
    return groupRead.value
  }
  const gid = process.getgid?.()
  const value =
    gid !== undefined &&
    groupIsPrivate(
      {
        group: output("/usr/bin/getent", ["group", String(gid)]),
        passwd: output("/usr/bin/getent", ["passwd"]),
      },
      runnerName(),
      gid,
    )
  groupRead = { value, at: now }
  return value
}

/**
 * True when the mode bits of `stat` let a user other than the runner's user
 * write it. Group write counts on macOS, where each local user is in the
 * group `staff`. On Linux it counts unless the group is the runner's
 * private group (`privateGroup`).
 */
function othersWrite(stat: Stats): boolean {
  if ((stat.mode & 0o002) !== 0) return true
  if ((stat.mode & 0o020) === 0) return false
  if (process.platform === "darwin") return true
  return stat.gid !== process.getgid?.() || !privateGroup()
}

/**
 * True when the runner's user (or root, with `root`) owns the path of
 * `stat` and its mode bits let no other user write it.
 */
export function ownedAlone(stat: Stats, root: boolean): boolean {
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid && !(root && stat.uid === 0)) {
    return false
  }
  return !othersWrite(stat)
}

/**
 * True when a folder that other users can write still keeps the entry
 * `below` in it from them: root owns the folder, its sticky bit is set, and
 * root owns `below` too. Then only root can rename or remove `below`, as in
 * `/nix/store` (mode 1775, root:nixbld) or `/tmp`. With no entry (a missing
 * path, or the folder itself as the end), another user can make one, so it
 * does not count.
 */
export function stickyKeeps(folder: Stats, below: Stats | null): boolean {
  return (
    below !== null &&
    folder.uid === 0 &&
    (folder.mode & 0o1000) !== 0 &&
    below.uid === 0
  )
}

/**
 * True when the text of `ls` shows an ACL that lets a user other than
 * `owner` write a path. macOS (`/bin/ls -lde`): an `allow` entry with a
 * right of `ACL_WRITE` for any user or group but `user:<owner>`. Linux
 * (`ls -ld`): a path with an ACL, the `+` after its mode. The group bits of
 * a path with an ACL are its mask, so the rule asks only for a path with
 * the group write bit, where a named entry can write.
 */
export function lsGrantsWrite(
  listed: string,
  platform: "darwin" | "linux",
  owner: string,
): boolean {
  for (const line of listed.split("\n")) {
    if (platform === "linux") {
      if (line.split(" ")[0]?.endsWith("+") === true) return true
      continue
    }
    const entry = /^\s*\d+: (.+)$/.exec(line)?.[1]
    if (entry === undefined) continue
    const words = entry.trim().split(/\s+/)
    if (!words.includes("allow") || words[0] === `user:${owner}`) continue
    const granted = (words.at(-1) ?? "").split(",")
    if (granted.some((right) => ACL_WRITE.has(right))) return true
  }
  return false
}

/**
 * True when an ACL of a seen path lets a user other than the runner's user
 * write it: the mode bits do not show an ACL. It reads each path on macOS,
 * and each path with the group write bit on Linux (`lsGrantsWrite`). A
 * failed read counts as a grant.
 */
export function aclWrite(seen: readonly Seen[]): boolean {
  const darwin = process.platform === "darwin"
  const paths = [
    ...new Set(
      seen
        .filter((one) => darwin || (one.stat.mode & 0o020) !== 0)
        .map((one) => one.path),
    ),
  ]
  for (const batch of batches(paths)) {
    const listed = output("/bin/ls", [darwin ? "-lde" : "-ld", "--", ...batch])
    if (listed === null) return true
    if (lsGrantsWrite(listed, darwin ? "darwin" : "linux", runnerName())) {
      return true
    }
  }
  return false
}
