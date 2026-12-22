import {
  commitShaSchema,
  type Command,
  type Refusal,
} from "@jrnxf/agents/chat/protocol"

import {
  formatRepository,
  GithubError,
  parseRepository,
  type FoundPullRequest,
  type GithubClient,
  type MergeMethod,
  type PullRequestRead,
} from "../github/client"
// The watch of pull requests (tools for threads spec 5.9). One loop in the
// runner, for every thread:
//
// - It checks the GitHub sign-in of `gh` at start and every 10m.
// - It reads each linked pull request that is open, one `gh api graphql`
//   query each: every 30s while a check runs or a window shows the thread,
//   else every 5m. The read that finds a merge or a close is the last one.
// - It finds the open pull request of the branch of each thread that is not
//   a child (a child shares the branch of its parent, spec 6.9): every 30s
//   while a turn runs, and once after a turn ends. One find for each
//   repository and branch in a tick serves each thread that asks for it.
//   A link by branch never takes a pull request that a thread holds.
//
// Each call runs on its own, with the time limit of the client, so a call
// that hangs holds one slot and no other thread. At most `calls` run at
// once.
import { branchOf as gitBranchOf, type PlaceBranch } from "./branch"

import type {
  GithubSignIn,
  PrLinkEvent,
  PullRequestView,
  ThreadPlace,
} from "@jrnxf/agents/chat/protocol"

import type { StoredPullRequest, Store } from "../store/store"

/** What the watch needs to know of a thread. */
export type WatchedThread = {
  id: string
  place: ThreadPlace
  /** The parent, for a child thread. */
  parent?: string
  archived: boolean
  /** A turn of the thread runs. */
  live: boolean
  /** The count of turns of the thread that started in this runner. */
  turns: number
  /** A window shows the thread: a reader has its stream open. */
  shown: boolean
}

/** The times of the watch, in ms, and the most calls at once. */
export type WatchPace = {
  /** While a check runs or a window shows the thread. */
  fast: number
  /** Else, while the pull request is open. */
  slow: number
  /** The sign-in check. */
  signIn: number
  /** How often the loop looks for work that is due. */
  tick: number
  /** The most `gh` calls at one time. */
  calls: number
}

export const WATCH_PACE: WatchPace = {
  fast: 30_000,
  slow: 5 * 60_000,
  signIn: 10 * 60_000,
  tick: 5_000,
  calls: 4,
}

export type WatchOptions = {
  github: GithubClient
  store: Pick<Store, "pullRequests" | "openPullRequests" | "saveRead">
  /** Each thread of the runner now. */
  threads(): WatchedThread[]
  /**
   * Links a pull request to a thread: the `pr.link` entry and the row in one
   * step. False when the thread has it already or is gone.
   */
  link(
    thread: string,
    event: PrLinkEvent,
    read: PullRequestRead,
  ): Promise<boolean>
  mergeCancelled(thread: string, number: number): Promise<void>
  /** The pull requests of a thread changed, or of each thread for null. */
  changed(thread: string | null): void
  /** The branch and the repository of a place. A test gives its own. */
  branchOf?: (place: ThreadPlace) => Promise<PlaceBranch | null>
  pace?: Partial<WatchPace>
  now?: () => number
}

type PullCommand = Extract<Command, { type: "pr.ready" | "pr.merge" }>
export type Watch = {
  command(command: PullCommand): Promise<Refusal | null>
  forget(thread: string): void
  /** The sign-in of `gh`, or undefined before the first check ends. */
  github(): GithubSignIn | undefined
  /** Resolves when the first sign-in check ends. */
  checked: Promise<void>
  /**
   * The pull requests of a thread, in the shape of the summary, or
   * undefined while `gh` is not signed in (spec 5.9).
   */
  pullRequests(thread: string): PullRequestView[] | undefined
  /** Reads the pull requests of a thread at the next tick, and its branch. */
  poke(thread: string): void
  /** Stops the loop. A call that runs ends with its time limit, unread. */
  stop(): void
}

/** The read of a new link, until the first read of the watch. */
function firstRead(found: { title: string; url: string }): PullRequestRead {
  return {
    title: found.title,
    url: found.url,
    state: "open",
    draft: false,
    merge: "unknown",
    review: null,
    checks: [],
    autoMerge: false,
  }
}

function isRead(value: unknown): value is PullRequestRead {
  if (typeof value !== "object" || value === null) return false
  const read = value as Partial<PullRequestRead>
  return (
    typeof read.title === "string" &&
    typeof read.url === "string" &&
    typeof read.state === "string" &&
    Array.isArray(read.checks)
  )
}

/** The view of a row on the summary (tools for threads spec 5.11). */
export function viewOf(
  row: StoredPullRequest,
  marked = false,
): PullRequestView | null {
  if (!isRead(row.read)) return null
  const read = row.read
  const mergeWhenGreen = read.autoMerge || marked
  return {
    number: row.number,
    title: read.title,
    state: read.state,
    checks: read.checks,
    fixer: null,
    tries: row.tries,
    triesLimit: null,
    mergeWhenGreen,
    ...(mergeWhenGreen
      ? { mergeWhenGreenBy: read.autoMerge ? "github" : "runner" }
      : {}),
    url: read.url,
    draft: read.draft,
    repository: row.repository,
    autoFix: row.autoFix,
    merge: read.merge,
    review: read.review,
    ...(read.head === undefined ? {} : { head: read.head }),
  }
}

function keyOf(row: { thread: string; repository: string; number: number }) {
  return `${row.thread}\n${row.repository}\n${row.number}`
}

function ended(row: StoredPullRequest): boolean {
  if (row.readAt === null || !isRead(row.read)) return false
  return row.read.state === "merged" || row.read.state === "closed"
}

function isClosed(row: StoredPullRequest): boolean {
  return ended(row) && isRead(row.read) && row.read.state === "closed"
}

/**
 * The most closed pull requests that get a read at the slow pace. Each one
 * costs 12 points an hour, and closed rows only grow, so the newest links
 * win: 20 cost at most 240 of the 5,000 points an hour (spec 5.9).
 */
export const MAX_CLOSED_READS = 20

/**
 * The closed pull requests to read at the slow pace: those of threads that
 * are not archived, newest link first, at most `MAX_CLOSED_READS`.
 */
export function closedToRead(
  rows: StoredPullRequest[],
  live: (thread: string) => boolean,
): StoredPullRequest[] {
  return rows
    .filter((row) => isClosed(row) && live(row.thread))
    .toSorted((a, b) => b.linkedAt - a.linkedAt)
    .slice(0, MAX_CLOSED_READS)
}

export function startWatch(options: WatchOptions): Watch {
  const { github, store } = options
  const pace = { ...WATCH_PACE, ...options.pace }
  const now = options.now ?? Date.now
  const branchOf = options.branchOf ?? gitBranchOf

  // A local approval lasts only for this process and this exact head.
  const marks = new Map<string, { head: string; method: MergeMethod }>()

  // A command supersedes any watch read that has not returned yet. Do not
  // let that read clear a new approval, even for the same head.
  const reading = new Map<string, StoredPullRequest | "command">()

  async function command(action: PullCommand): Promise<Refusal | null> {
    const { thread, number } = action
    const row = store
      .pullRequests(thread)
      .find(
        (r) =>
          r.repository === action.repository.toLowerCase() &&
          r.number === number,
      )
    const repository = row && parseRepository(row.repository)
    if (!row || !repository)
      return {
        code: "pr_unknown",
        message: "This pull request is not linked to this thread.",
      }
    const key = keyOf(row)
    const auto =
      row.approvedHead !== null || (isRead(row.read) && row.read.autoMerge)
    if (
      action.type === "pr.merge" &&
      action.when === "off" &&
      !marks.has(key) &&
      !auto
    )
      return null

    reading.set(key, "command")
    try {
      if (action.type === "pr.ready") {
        await github.ready(repository, number)
      } else if (action.when === "off") {
        marks.delete(key)
        if (auto) {
          await github.disableAuto(repository, number)
          const read = isRead(row.read)
            ? { ...row.read, autoMerge: false }
            : row.read
          store.saveRead(row, read, now(), null)
        }
      } else {
        const found = await github.read(repository, number)
        store.saveRead(row, found, now())
        options.changed(thread)
        const head = action.head
        if (
          !head ||
          !commitShaSchema.safeParse(head).success ||
          found.head !== head ||
          found.state !== "open"
        ) {
          return {
            code: "pr_changed",
            message:
              "Refresh the pull request and check its latest commit before merging.",
          }
        }
        const method = await github.mergeMethod(repository)
        const accepted = await github.merge(
          repository,
          number,
          head,
          method,
          action.when === "green",
        )
        marks.delete(key)
        if (accepted) {
          const autoMerge = action.when === "green"
          store.saveRead(
            row,
            { ...found, autoMerge },
            now(),
            autoMerge ? head : null,
          )
        } else if (found.checks.length === 0) {
          return {
            code: "pr_failed",
            message:
              "This pull request has no checks, so merge it now instead.",
          }
        } else {
          marks.set(key, { head, method })
        }
      }
      options.changed(thread)
      return null
    } catch (error) {
      if (!(error instanceof GithubError)) throw error
      return { code: "pr_failed", message: error.message }
    } finally {
      reading.delete(key)
      readSoon.add(thread)
      queueMicrotask(tick)
    }
  }

  let signIn: GithubSignIn | undefined
  let signInAt = Number.NEGATIVE_INFINITY
  let checking = false
  let stopped = false
  /** No read until then: the rate limit is used up. */
  let pausedUntil = 0
  let running = 0
  /** The keys of the reads and the looks that run. */
  const busy = new Set<string>()
  /** When a read or a look of a key last started, to space a failed one. */
  const tried = new Map<string, number>()
  /** The threads whose pull requests to read at the next tick. */
  const readSoon = new Set<string>()
  /** The threads whose branch to look at at the next tick. */
  const lookSoon = new Set<string>()
  /** The keys of ended rows to read once more: the pull request opened again. */
  const readAgain = new Set<string>()
  /** What each thread was at its last look: its turn count, and a live turn. */
  const looked = new Map<string, { turns: number; live: boolean }>()
  /** The threads whose last look got no answer: it is tried again. */
  const unanswered = new Set<string>()
  /** The count of ticks: a find serves the looks of its own tick. */
  let round = 0
  /** The finds of a repository and a branch, by the tick that started them. */
  const finds = new Map<
    string,
    { round: number; found: Promise<FoundPullRequest | null> }
  >()

  const { promise: checked, resolve: firstChecked } =
    Promise.withResolvers<void>()

  function checkSignIn() {
    if (checking || stopped) return
    checking = true
    signInAt = now()
    void github
      .signIn()
      .then((found) => {
        if (stopped) return
        const before = signIn
        signIn = found
        if (found !== before) {
          if (found !== "signed_in") {
            console.log(`The watch of pull requests waits: gh is ${found}.`)
          }
          options.changed(null)
          if (found === "signed_in") tick()
        }
      })
      .finally(() => {
        checking = false
        firstChecked()
      })
  }

  /** A failed call: a sign-in problem checks the sign-in at once. */
  function failed(error: unknown, what: string) {
    if (!(error instanceof GithubError)) {
      console.error(error)
      return
    }
    if (error.kind === "signed_out" || error.kind === "missing") {
      checkSignIn()
      return
    }
    if (error.kind === "rate_limit") pausedUntil = now() + pace.slow
    // The sentence of the client only: the output of `gh` stays out of
    // the log.
    console.log(`The watch could not read ${what}: ${error.message}`)
  }

  /** Runs one call in a free slot. False when no slot is free. */
  function launch(
    key: string,
    what: string,
    work: () => Promise<void>,
  ): boolean {
    if (running >= pace.calls) return false
    running += 1
    busy.add(key)
    tried.set(key, now())
    void work()
      .catch((error: unknown) => failed(error, what))
      .finally(() => {
        running -= 1
        busy.delete(key)
        if (reading.get(key) !== "command") reading.delete(key)
      })
    return true
  }

  /** Reads one pull request. False when no slot is free. */
  function read(row: StoredPullRequest): boolean {
    const repository = parseRepository(row.repository)
    // A row with a repository that is not `owner/name` is never read.
    if (repository === null) return true
    const what = `${row.repository}#${row.number}`
    const key = keyOf(row)
    if (reading.get(key) === "command") return true
    return launch(key, what, async () => {
      const mark = marks.get(key)
      reading.set(key, row)
      const found = await github.read(repository, row.number)
      if (stopped || reading.get(key) !== row) return
      if (
        row.approvedHead &&
        found.autoMerge &&
        found.head !== row.approvedHead
      ) {
        await github.disableAuto(repository, row.number)
        if (stopped || reading.get(key) !== row) return
        if (!store.saveRead(row, { ...found, autoMerge: false }, now(), null))
          return
        options.changed(row.thread)
        await options.mergeCancelled(row.thread, row.number)
        return
      }
      const approvedHead =
        found.autoMerge && found.state === "open" ? row.approvedHead : null
      if (!store.saveRead(row, found, now(), approvedHead)) return
      options.changed(row.thread)
      // No read that started before the owner opted in can trigger a merge.
      // An off command during the read also invalidates it.
      if (!mark || marks.get(key) !== mark) return
      if (
        found.state !== "open" ||
        found.head !== mark.head ||
        found.autoMerge
      ) {
        marks.delete(key)
        options.changed(row.thread)
        return
      }
      if (
        found.draft ||
        found.merge !== "clean" ||
        !found.green ||
        found.checks.length === 0 ||
        !found.checks.every((check) => check.state === "passed")
      )
        return
      // The slot stays busy through the merge, so no other tick can repeat it.
      await github.merge(repository, row.number, mark.head, mark.method, false)
      if (stopped) return
      if (marks.get(key) === mark) marks.delete(key)
      options.changed(row.thread)
      const after = await github.read(repository, row.number)
      if (
        !stopped &&
        reading.get(key) === row &&
        store.saveRead(row, after, now())
      )
        options.changed(row.thread)
    })
  }

  /** The find of a branch, shared by each look of the same tick. */
  function find(
    repository: PlaceBranch["repository"],
    branch: string,
    at: number,
  ): Promise<FoundPullRequest | null> {
    const key = `${formatRepository(repository).toLowerCase()}\n${branch}`
    const shared = finds.get(key)
    if (shared !== undefined && shared.round === at) return shared.found
    const found = github.find(repository, branch)
    finds.set(key, { round: at, found })
    // Each look that waits on it handles a failure. This catch keeps a
    // failure with no look left from being unhandled.
    found.catch(() => undefined)
    return found
  }

  /** Looks for the pull request of the branch of a thread. */
  function look(thread: WatchedThread): boolean {
    const what = `the branch of thread ${thread.id}`
    const at = round
    return launch(`branch\n${thread.id}`, what, async () => {
      // The look is done when it gets an answer, with or without a pull
      // request. A failed one (a network error) stays in the set.
      unanswered.add(thread.id)
      const place = await branchOf(thread.place)
      if (place === null || stopped) {
        unanswered.delete(thread.id)
        return
      }
      const found = await find(place.repository, place.branch, at)
      unanswered.delete(thread.id)
      if (found === null || stopped) return
      const repository = formatRepository(place.repository)
      const known = store
        .pullRequests(thread.id)
        .find(
          (row) =>
            row.repository === repository.toLowerCase() &&
            row.number === found.number,
        )
      if (known !== undefined) {
        // An open pull request that the thread has as merged or closed
        // opened again: read it once more.
        if (ended(known)) {
          readAgain.add(keyOf(known))
          readSoon.add(thread.id)
        }
        return
      }
      const event: PrLinkEvent = {
        type: "pr.link",
        repository,
        number: found.number,
        url: found.url,
        title: found.title,
        by: "branch",
      }
      if (await options.link(thread.id, event, firstRead(found))) {
        // The first read of the new link comes at the next tick.
        readSoon.add(thread.id)
        options.changed(thread.id)
      }
    })
  }

  function due(key: string, last: number | null, fast: boolean, at: number) {
    if (busy.has(key)) return false
    const since = Math.max(
      last ?? Number.NEGATIVE_INFINITY,
      tried.get(key) ?? Number.NEGATIVE_INFINITY,
    )
    return at - since >= (fast ? pace.fast : pace.slow)
  }

  /**
   * A look of the branch is due while a turn runs, at the fast pace, and
   * once when a turn started or ended since the last look. A look that got
   * no answer is tried again at the slow pace. An idle thread gets no other
   * look: its branch has no new pull request of its own.
   */
  function lookDue(thread: WatchedThread, key: string, at: number) {
    if (busy.has(key)) return false
    const last = looked.get(thread.id)
    if (thread.live) {
      return last?.turns !== thread.turns || due(key, null, true, at)
    }
    const changed =
      last === undefined
        ? thread.turns > 0
        : last.live || last.turns !== thread.turns
    if (changed) return true
    return unanswered.has(thread.id) && due(key, null, false, at)
  }

  function tick() {
    if (stopped) return
    const at = now()
    round += 1
    for (const [key, shared] of finds) {
      if (shared.round < round) finds.delete(key)
    }
    if (at - signInAt >= pace.signIn) checkSignIn()
    if (signIn !== "signed_in" || at < pausedUntil) return
    const threads = new Map(options.threads().map((t) => [t.id, t]))
    const toRead = new Set(readSoon)
    readSoon.clear()
    const toLook = new Set(lookSoon)
    lookSoon.clear()
    /** The keys that this tick sees: the other `tried` keys go. */
    const seen = new Set<string>()
    const again = [...readAgain].flatMap((key) => {
      const thread = key.slice(0, key.indexOf("\n"))
      return store.pullRequests(thread).filter((row) => keyOf(row) === key)
    })
    // A closed pull request can open again on github.com, with no turn of
    // the thread: its row is read at the slow pace, while the thread is not
    // archived. A merged one cannot open again.
    const closed = closedToRead(store.pullRequests(), (id) => {
      const thread = threads.get(id)
      return thread !== undefined && !thread.archived
    })
    const slow = new Set(closed.map(keyOf))
    for (const row of [...store.openPullRequests(), ...closed, ...again]) {
      const thread = threads.get(row.thread)
      const key = keyOf(row)
      if (thread === undefined || seen.has(key)) continue
      seen.add(key)
      const once = readAgain.has(key) && !busy.has(key)
      const over = ended(row)
      if (over && !once && !slow.has(key)) continue
      const checkRuns =
        !over &&
        isRead(row.read) &&
        row.read.checks.some((check) => check.state === "running")
      if (toRead.has(row.thread) && busy.has(key)) readSoon.add(row.thread)
      const ask = toRead.has(row.thread) && !busy.has(key)
      if (
        !ask &&
        !once &&
        !due(
          key,
          row.readAt,
          row.approvedHead !== null ||
            marks.has(key) ||
            checkRuns ||
            (!over && thread.shown),
          at,
        )
      ) {
        continue
      }
      if (!read(row)) {
        if (ask) readSoon.add(row.thread)
        return
      }
      readAgain.delete(key)
    }
    for (const thread of threads.values()) {
      // A child shares the branch of its parent, so it gets no link by
      // branch (spec 6.9). An archived thread does no new work.
      if (thread.parent !== undefined || thread.archived) continue
      if (thread.place.folder === undefined) continue
      const key = `branch\n${thread.id}`
      seen.add(key)
      const ask = toLook.has(thread.id) && !busy.has(key)
      if (!ask && !lookDue(thread, key, at)) continue
      if (!look(thread)) {
        if (ask) lookSoon.add(thread.id)
        return
      }
      looked.set(thread.id, { turns: thread.turns, live: thread.live })
    }
    for (const key of tried.keys()) {
      if (!seen.has(key) && !busy.has(key)) tried.delete(key)
    }
    for (const key of readAgain) {
      if (!seen.has(key)) readAgain.delete(key)
    }
    for (const id of looked.keys()) {
      if (!threads.has(id)) looked.delete(id)
    }
    for (const id of unanswered) {
      if (!threads.has(id)) unanswered.delete(id)
    }
  }

  const timer = setInterval(tick, pace.tick)
  checkSignIn()

  return {
    command,
    forget(thread) {
      for (const key of marks.keys())
        if (key.startsWith(`${thread}\n`)) marks.delete(key)
    },
    github: () => signIn,
    checked,
    pullRequests(thread) {
      if (signIn !== "signed_in") return undefined
      return store
        .pullRequests(thread)
        .flatMap((row) => viewOf(row, marks.has(keyOf(row))) ?? [])
    },
    poke(thread) {
      readSoon.add(thread)
      lookSoon.add(thread)
      queueMicrotask(tick)
    },
    stop() {
      stopped = true
      clearInterval(timer)
    },
  }
}
