// A setting file of the shell is written to a temp file first, which then
// takes the place of the file. A quit or a crash in the write never leaves
// an empty or a half file: the old file stays whole.

import { renameSync, rmSync, writeFileSync } from "node:fs"
import { rename, rm, writeFile } from "node:fs/promises"

function tempOf(file: string): string {
  return `${file}.${process.pid}.tmp`
}

export function saveSync(file: string, text: string): void {
  const temp = tempOf(file)
  try {
    writeFileSync(temp, text)
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

export async function save(file: string, text: string): Promise<void> {
  const temp = tempOf(file)
  try {
    await writeFile(temp, text)
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}
