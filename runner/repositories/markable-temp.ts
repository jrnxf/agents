// A temp folder that can hold a trust mark, for the tests. A mark refuses a
// folder below a folder that another user can write (runner spec 5.11), and
// the temp folder of Linux is `/tmp`, which each user can write. The temp
// folder of macOS is the user's own, below root-owned folders.
import { mkdirSync, mkdtempSync, realpathSync, rmdirSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { canHoldMark } from "./path"

let root: string | undefined
let homeRoot: string | undefined

/**
 * A private folder in the home folder that can hold a mark, outside the temp
 * folder: for a test that must not make its folders in `/var/folders`, which
 * macOS guards as a whole. The tests remove what they make in it.
 */
export function markableHomeDir(): string {
  if (homeRoot !== undefined) return homeRoot
  const folder = join(homedir(), ".cache", "agents-runner-tests")
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  homeRoot = realpathSync(folder)
  return homeRoot
}

/**
 * The folder in which a test makes folders that it marks: the temp folder
 * when a folder in it can hold a mark, else a private folder in the home
 * folder. The tests remove what they make in it.
 */
export function markableTempdir(): string {
  if (root !== undefined) return root
  const probe = realpathSync(mkdtempSync(join(tmpdir(), "markable-")))
  const markable = canHoldMark(probe, { underHome: false })
  rmdirSync(probe)
  root = markable ? realpathSync(tmpdir()) : markableHomeDir()
  return root
}
