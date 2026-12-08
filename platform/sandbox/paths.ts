// The paths of a sandbox, which podman.ts and fake.ts share, so a path names
// the same file in both.

import { posix } from "node:path"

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
 * The absolute path of the file `path` in the folder `dir`, or null when
 * `path` is absolute, empty, has an empty, `.` or `..` part, or leaves `dir`.
 * GNU tar refuses a `..` part, so the fake and the Podman sandbox refuse the
 * same paths.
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
