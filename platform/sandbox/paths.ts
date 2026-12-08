// The paths of a sandbox, which podman.ts and fake.ts share, so a path names
// the same file in both.

import { createHash } from "node:crypto"
import { posix } from "node:path"

import type { SkillSetFile } from "./types"

/** Where the volume of a run is in its container. */
export const WORK = "/work"

/**
 * The absolute path of a file in the volume. A relative path starts at
 * /work. A path outside /work is refused: the image is read-only, and /tmp
 * does not live past a restart.
 */
export function inVolume(path: string): string {
  const absolute = posix.resolve(WORK, path)
  if (!absolute.startsWith(`${WORK}/`)) {
    throw new Error(`The path ${JSON.stringify(path)} is outside ${WORK}.`)
  }
  return absolute
}

/**
 * Where the skill folder of a run is in its container (decision 0004). It is
 * outside /work, so a copy of the volume never takes a skill along.
 */
export const SKILLS = "/run/skills"

/**
 * The absolute path of the file `path` in the folder `dir`, or null when
 * `path` is absolute, empty, has an empty, `.` or `..` part, or leaves `dir`.
 * The fake and the Podman sandbox refuse the same paths.
 */
export function inFolder(dir: string, path: string): string | null {
  if (path.startsWith("/")) return null
  const parts = path.split("/")
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    return null
  }
  const absolute = posix.resolve(dir, path)
  return absolute.startsWith(`${dir}/`) ? absolute : null
}

/**
 * The folder name of a skill set: a hash of the path, the mode and the bytes
 * of each file. A changed set gets a new name, so `claude` gets a new path.
 */
export function skillSetName(files: readonly SkillSetFile[]): string {
  const hash = createHash("sha256")
  const sorted = files.toSorted((one, other) =>
    one.path < other.path ? -1 : one.path > other.path ? 1 : 0,
  )
  for (const file of sorted) {
    // A path holds no NUL, and the length ends the bytes.
    hash.update(
      `${file.path}\0${file.executable ? "x" : "-"}\0${file.bytes.byteLength}\0`,
    )
    hash.update(file.bytes)
  }
  return hash.digest("hex")
}
