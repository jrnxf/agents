// The log of the runner (runner issue 07, item 6). The runner writes its own
// file, so it can rename it: at start, and when the file is over the limit,
// it moves the file to `runner.log.1` and opens a new one. A file that
// launchd opened for `StandardOutPath` stays open in the job, so the runner
// does not use one. No data exists for the size.
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  writeSync,
} from "node:fs"
import { join } from "node:path"

/** The name of the log file in the log folder. */
export const LOG_FILE = "runner.log"

/** The size at which the log moves to `runner.log.1`, in bytes. */
export const LOG_LIMIT_BYTES = 10 * 1024 * 1024

export type RunnerLog = {
  /** Writes one line, with the time in front. */
  line(text: string): void
  close(): void
}

export function openRunnerLog(
  folder: string,
  { limit = LOG_LIMIT_BYTES }: { limit?: number } = {},
): RunnerLog {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  // `mkdirSync` keeps the mode of a folder that exists, as one that launchd
  // made with mode 0744.
  chmodSync(folder, 0o700)
  const path = join(folder, LOG_FILE)
  let fd = -1
  let size = 0

  function rotate() {
    if (fd !== -1) closeSync(fd)
    if (existsSync(path)) renameSync(path, `${path}.1`)
    fd = openSync(path, "a", 0o600)
    size = 0
  }

  rotate()
  return {
    line(text) {
      const bytes = Buffer.from(`${new Date().toISOString()} ${text}\n`)
      if (size > 0 && size + bytes.length > limit) rotate()
      writeSync(fd, bytes)
      size += bytes.length
    },
    close() {
      if (fd === -1) return
      closeSync(fd)
      fd = -1
    },
  }
}
