// The count of the runner's failed starts (runner issue 27). launchd starts
// the runner again 10s after each exit with a status other than 0, with no
// limit. So a start that fails in the same way each time loops for as long
// as the owner is logged in. The runner counts its own starts, as systemd
// (`StartLimitBurst=`) and pm2 (`max_restarts`) do, and stops the loop with
// a clean exit, which `SuccessfulExit` false does not restart.
//
// The desktop shell removes the record when the owner starts the runner, so
// this file uses only `node:` modules, as each file behind the door does.
import { randomUUID } from "node:crypto"
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** The record of the recent starts, in the log folder. */
export const STARTS_FILE = "starts.json"

/** The burst of systemd (`DefaultStartLimitBurst=`). */
export const START_LIMIT = 5

/**
 * The window of the count. launchd waits 10s between two starts, so the
 * 10s of systemd never holds 2. 5 minutes holds the starts of one loop, and
 * a start at the next login is out of it.
 */
export const START_WINDOW_MS = 5 * 60_000

/**
 * A run this long since its start clears the record: the time after which
 * Docker resets its wait. Docker and pm2 each count it from the start of
 * the process. No data exists for the best value.
 */
export const STABLE_MS = 10_000

/** More times than the limit say nothing more. */
const KEPT = 50

/** What a start does: it goes on, or it stops the loop. */
export type StartCount = { stop: boolean; times: number[] }

/**
 * The count of one start at `now`, over the times of the record. A time in
 * the window counts. A stopped start adds no time, so the record does not
 * grow while launchd is still told to stop.
 */
export function countStart(times: readonly number[], now: number): StartCount {
  const recent = times.filter(
    (time) => time <= now && now - time < START_WINDOW_MS,
  )
  if (recent.length >= START_LIMIT) return { stop: true, times: recent }
  return { stop: false, times: [...recent, now].slice(-KEPT) }
}

function readTimes(path: string): number[] {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return []
  }
  try {
    const value: unknown = JSON.parse(text)
    if (!Array.isArray(value)) return []
    return value
      .filter((time): time is number => Number.isFinite(time))
      .slice(-KEPT)
  } catch {
    return []
  }
}

/**
 * Writes a new file and renames it over the record. `wx` does not follow a
 * link that waits at the temporary name, and the rename replaces a link at
 * the record, so the write never goes through a link.
 */
function writeTimes(path: string, times: readonly number[]) {
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(times), { flag: "wx", mode: 0o600 })
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/** The owner's start: the next start of the runner gets a full try. */
export function clearStarts(folder: string) {
  rmSync(join(folder, STARTS_FILE), { force: true })
}

/**
 * Counts this start of the runner in `folder`, the log folder. It gives
 * false when the runner must stop the loop: it then wrote the line that
 * says so. Else it clears the record after a stable run.
 *
 * A record that cannot be read or written never stops a start: it would
 * keep the runner down for a fault of the log folder alone.
 */
export function admitStart(
  folder: string,
  {
    now = Date.now(),
    stableMs = STABLE_MS,
  }: { now?: number; stableMs?: number } = {},
): boolean {
  const path = join(folder, STARTS_FILE)
  const count = countStart(readTimes(path), now)
  if (count.stop) {
    console.log(
      `The runner does not start: it failed to start ${START_LIMIT} times in ${START_WINDOW_MS / 60_000}m. The log lines of those starts say why. Start it again from the app.`,
    )
    return false
  }
  try {
    writeTimes(path, count.times)
  } catch (error) {
    console.log(
      `The count of the starts could not be written: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  // `unref`: the timer keeps no process alive. A start that fails exits
  // first, so it stays in the record.
  setTimeout(() => {
    try {
      clearStarts(folder)
    } catch (error) {
      console.log(
        `The count of the starts could not be removed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }, stableMs).unref()
  return true
}
