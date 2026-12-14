// The state of the pull request of each thread: open, merged or closed
// (thread feed). The service learns it with a GitHub read, as it gets no
// pull request event. The feed asks only for the pull requests that it
// shows, and a state is read again only when it is a minute old and not
// merged, so GitHub gets at most one read per repository each minute while
// the owner looks. The feed waits a short time for a read, and else shows
// the stored state, which the read updates for the next load.
//
// A sweep every 15m reads each pull request of a run that is not final, so
// the outcomes of an agent are known also when no one looks (run outcomes
// spec 5.1).

import {
  listPullsToSweep,
  readPullStates,
  writePullStates,
  type PullKey,
  type PullRead,
  type PullState,
} from "../db/pull-states"

import type { Db } from "../db/pool"
import type { PullRequestRead } from "../tickets/claim-moves"
import type { TicketReader } from "../tickets/github"

export type { PullKey, PullRead, PullState }

/** The graphile-worker task of the sweep. */
export const PULL_STATES_TASK = "outcomes:pull-states"

/** The crontab line of the sweep: every 15m, one attempt. */
export const pullStatesCrontab = `*/15 * * * * ${PULL_STATES_TASK} ?id=outcomes-pull-states&jobKey=outcomes-pull-states&max=1`

/**
 * Reads the states of pull requests of one repository. A number that is not
 * a pull request is null. It throws when GitHub fails.
 */
export type PullReader = (
  repository: string,
  numbers: readonly number[],
) => Promise<Map<number, PullRead | null>>

export type PullStates = {
  /** The known state of each pull request, by `pullKey`. */
  states(pulls: readonly PullKey[]): Promise<Map<string, PullState>>
}

function pullReadOf(pull: PullRequestRead): PullRead {
  const state: PullState =
    pull.merged || pull.state === "MERGED"
      ? "merged"
      : pull.state === "CLOSED"
        ? "closed"
        : "open"
  return { state, mergedAt: pull.mergedAt, closedAt: pull.closedAt }
}

/** The pull request read of the GitHub App, through the ticket reader. */
export function pullReaderOf(
  reader: Pick<TicketReader, "readTick">,
): PullReader {
  return async (repository, numbers) => {
    const read = await reader.readTick(repository, [], numbers)
    return new Map(
      [...read.pullRequests].map(([number, pull]) => [
        number,
        pull === null ? null : pullReadOf(pull),
      ]),
    )
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Reads the pull requests of one repository and stores what GitHub knows.
 * A failed read writes one log line and stores nothing.
 */
async function readRepository(
  deps: {
    db: Db
    read: PullReader
    now: () => Date
    log: (line: string) => void
  },
  repository: string,
  numbers: readonly number[],
): Promise<void> {
  try {
    const found = await deps.read(repository, numbers)
    await writePullStates(
      deps.db,
      [...found].flatMap(([number, pull]) =>
        pull === null ? [] : [{ repository, number, ...pull }],
      ),
      deps.now(),
    )
  } catch (error) {
    deps.log(
      `The pull request read of ${repository} failed: ${describeError(error)}`,
    )
  }
}

/**
 * One tick of the sweep: one read for each repository with a pull request
 * that is not final. The first tick reads the whole history.
 */
export async function sweepPullStates(deps: {
  db: Db
  read: PullReader
  now?: () => Date
  log?: (line: string) => void
}): Promise<void> {
  const now = deps.now ?? (() => new Date())
  const log = deps.log ?? ((line: string) => console.error(line))
  const byRepository = new Map<string, number[]>()
  for (const pull of await listPullsToSweep(deps.db, now())) {
    const numbers = byRepository.get(pull.repository) ?? []
    numbers.push(pull.number)
    byRepository.set(pull.repository, numbers)
  }
  for (const [repository, numbers] of byRepository) {
    await readRepository(
      { db: deps.db, read: deps.read, now, log },
      repository,
      numbers,
    )
  }
}

/** The pull requests whose last read time the service keeps. */
const triedCap = 5_000

export function pullKey(pull: PullKey): string {
  return `${pull.repository}#${pull.number}`
}

export function createPullStates(deps: {
  db: Db
  /** With none, the service has no GitHub App, and states stay unknown. */
  read?: PullReader | undefined
  /** How long a feed waits for a read. */
  waitMs?: number
  /** How old an open or closed state is before the next read. */
  staleMs?: number
  now?: () => Date
  log?: (line: string) => void
}): PullStates {
  const { db, read } = deps
  const waitMs = deps.waitMs ?? 1_000
  const staleMs = deps.staleMs ?? 60_000
  const now = deps.now ?? (() => new Date())
  const log = deps.log ?? ((line: string) => console.error(line))
  // The reads that run now, by pull request, so two feeds share one read.
  const reading = new Map<string, Promise<void>>()
  // The start of the last read of each pull request. A read that fails, or
  // that finds no pull request, stores no state, so this keeps it to one
  // read a minute too.
  const tried = new Map<string, number>()

  return {
    async states(pulls) {
      const unique = new Map(pulls.map((pull) => [pullKey(pull), pull]))
      if (unique.size === 0) return new Map()
      const stored = await readPullStates(db, [...unique.values()])
      const known = new Map(stored.map((row) => [pullKey(row), row]))
      if (read !== undefined) {
        const time = now().getTime()
        const stale = [...unique].filter(([key]) => {
          const row = known.get(key)
          const old =
            row === undefined ||
            (row.state !== "merged" &&
              time - row.checkedAt.getTime() >= staleMs)
          return old && time - (tried.get(key) ?? -Infinity) >= staleMs
        })
        const waits = [...unique.keys()].flatMap((key) => {
          const running = reading.get(key)
          return running === undefined ? [] : [running]
        })
        const byRepository = new Map<string, number[]>()
        for (const [key, pull] of stale) {
          if (reading.has(key)) continue
          const numbers = byRepository.get(pull.repository) ?? []
          numbers.push(pull.number)
          byRepository.set(pull.repository, numbers)
        }
        for (const [repository, numbers] of byRepository) {
          const done = readRepository(
            { db, read, now, log },
            repository,
            numbers,
          )
          waits.push(done)
          for (const number of numbers) {
            const key = pullKey({ repository, number })
            reading.set(key, done)
            // Map order is the order of the last read, so the first key is
            // the oldest. The cap keeps the map small on a long uptime.
            tried.delete(key)
            tried.set(key, time)
            if (tried.size > triedCap) {
              const oldest = tried.keys().next().value
              if (oldest !== undefined) tried.delete(oldest)
            }
            void done.finally(() => {
              if (reading.get(key) === done) reading.delete(key)
            })
          }
        }
        if (waits.length > 0) {
          let timer: ReturnType<typeof setTimeout> | undefined
          await Promise.race([
            Promise.all(waits),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, waitMs)
            }),
          ])
          clearTimeout(timer)
          for (const row of await readPullStates(db, [...unique.values()])) {
            known.set(pullKey(row), row)
          }
        }
      }
      return new Map([...known].map(([key, row]) => [key, row.state]))
    },
  }
}
