// The trust step of a new thread (thread screens spec 5.13, issue 06 item
// 9): the folders that the owner trusts, and the check before the first
// thread in a folder. An SDK session shows no trust dialog, so the hooks and
// the MCP servers of a repository run on its first turn: the app asks
// first. The runner keeps no trust mark yet (spec 5.14), so the marks live
// in a store that the app gives, on the Mac of the runner.
import { z } from "zod"

import type { StoragePort } from "./threads"

/** The key of the trusted folders in the storage port. */
export const TRUST_KEY = "agents.trusted-folders.v1"

const trustedSchema = z.array(z.string())

/**
 * A folder path with its `.` and `..` parts resolved, no double and no
 * trailing separator, except the root. A `..` above the root stays at the
 * root.
 */
function normalized(folder: string): string {
  const trimmed = folder.trim()
  if (trimmed === "") return ""
  const absolute = trimmed.startsWith("/")
  const parts: string[] = []
  for (const part of trimmed.split("/")) {
    if (part === "" || part === ".") continue
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") {
      parts.pop()
    } else if (part !== ".." || !absolute) {
      parts.push(part)
    }
  }
  const path = parts.join("/")
  return absolute ? `/${path}` : path
}

/** True when `folder` is `parent`, or a folder inside it. */
export function isInside(folder: string, parent: string): boolean {
  const child = normalized(folder)
  const root = normalized(parent)
  if (child === "" || root === "") return false
  if (child === root) return true
  return child.startsWith(root === "/" ? "/" : `${root}/`)
}

/**
 * True when a new thread in `folder` must ask first: no trusted folder is
 * the folder or a parent of it.
 */
export function needsTrust(
  folder: string,
  trusted: readonly string[],
): boolean {
  return !trusted.some((parent) => isInside(folder, parent))
}

/** The trust marks of the app, over its store. */
export type TrustMarks = {
  /** The trusted folders. */
  folders(): readonly string[]
  /** True when a new thread in the folder must ask first. */
  needsTrust(folder: string): boolean
  /** Marks a folder as trusted. */
  trust(folder: string): void
}

function read(storage: StoragePort): string[] {
  let text: string | null = null
  try {
    text = storage.get(TRUST_KEY)
  } catch {
    return []
  }
  if (text === null) return []
  try {
    const parsed = trustedSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

/**
 * The trust marks in a storage port. Each read goes to the port, so a mark
 * from another window counts. A port that throws keeps the marks of this
 * session only.
 */
export function trustMarks(storage: StoragePort): TrustMarks {
  // The marks of this session, for a port that refuses a write.
  const session = new Set<string>()
  const folders = () => [...new Set([...read(storage), ...session])]
  return {
    folders,
    needsTrust: (folder) => needsTrust(folder, folders()),
    trust(folder) {
      const path = normalized(folder)
      if (path === "") return
      session.add(path)
      const all = [...new Set([...read(storage), path])]
      try {
        storage.set(TRUST_KEY, JSON.stringify(all))
      } catch {
        // A private window or a full store: the mark stays in memory.
      }
    },
  }
}
