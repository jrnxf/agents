// The state of the pull request of each thread: open, merged or closed
// (thread feed). The service learns it with a GitHub read, as it gets no
// pull request event. The feed asks only for the pull requests that it
// shows, and a state is read again only when it is a minute old and not
// merged, so GitHub gets at most one read per repository each minute while
// the owner looks. The feed waits a short time for a read, and else shows
// the stored state, which the read updates for the next load.

import {
  readPullStates,
  writePullStates,
  type PullState,
} from "../db/pull-states"

import type { Db } from "../db/pool"

export type { PullState }

export type PullKey = { repository: string; number: number }

/**
 * Reads the states of pull requests of one repository. A number that is not
 * a pull request is null. It throws when GitHub fails.
 */
export type PullReader = (
  repository: string,
  numbers: readonly number[],
) => Promise<Map<number, PullState | null>>

export type PullStates = {
  /** The known state of each pull request, by `pullKey`. */
  states(pulls: readonly PullKey[]): Promise<Map<string, PullState>>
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

  async function readRepository(
    reader: PullReader,
    repository: string,
    numbers: readonly number[],
  ): Promise<void> {
    try {
      const found = await reader(repository, numbers)
      await writePullStates(
        db,
        [...found].flatMap(([number, state]) =>
          state === null ? [] : [{ repository, number, state }],
        ),
        now(),
      )
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      log(`The pull request read of ${repository} failed: ${text}`)
    }
  }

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
          const done = readRepository(read, repository, numbers)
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
