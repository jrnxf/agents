// A setting file of the shell is written to a temp file first, which then
// takes the place of the file. A quit or a crash in the write never leaves
// an empty or a half file: the old file stays whole.

import { randomUUID } from "node:crypto"
import { renameSync, rmSync, writeFileSync } from "node:fs"
import { rename, rm, writeFile } from "node:fs/promises"

/** Two writes of one file at the same time each get their own temp file. */
function tempOf(file: string): string {
  return `${file}.${randomUUID()}.tmp`
}

export function saveSync(file: string, text: string): void {
  const temp = tempOf(file)
  try {
    writeFileSync(temp, text)
    renameSync(temp, file)
  } catch (error) {
    // The write error is the one to report, not a failed cleanup.
    try {
      rmSync(temp, { force: true })
    } catch {
      // The temp file stays: the next write of this file uses a new name.
    }
    throw error
  }
}

export async function save(file: string, text: string): Promise<void> {
  const temp = tempOf(file)
  try {
    await writeFile(temp, text)
    await rename(temp, file)
  } catch (error) {
    // The write error is the one to report, not a failed cleanup.
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}
