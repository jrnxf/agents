// The git calls of the worktree place (runner spec 5.12). Each call runs
// `git` with the `PATH` of the owner's login shell, which the runner puts in
// its own environment at start (`runner/launchd/shell-path.ts`), and with a
// time limit that kills the whole process group.
//
// The folder is trusted before any call runs (runner spec 5.11). Still, a
// branch of a pull request can carry files that git would run: a hook under
// a relative `core.hooksPath` such as `.husky`, or a file system monitor
// with a relative path. So no hook and no monitor runs here. A name from a
// device never reaches git where an option can stand: each one passed
// `isGitName` (no `-` first), and a base goes through `rev-parse
// --end-of-options` to a commit first.
import { isGitName } from "@jrnxf/agents/chat/protocol"

import { RunAborted, runLimited, TimeLimitReached } from "../github/limited"

/** The time limit of a local git call, in ms. */
export const LOCAL_LIMIT_MS = 10_000
/** The time limit of the fetch of the base (runner spec 5.12), in ms. */
export const FETCH_LIMIT_MS = 30_000
/** The time limit of `git worktree add`: a checkout of a large tree. */
export const ADD_LIMIT_MS = 120_000
const OUTPUT_TAIL_BYTES = 65_536

/**
 * Config of each call. It wins over each file of the repository: no hook
 * (`post-checkout`, `reference-transaction`), no file system monitor, and
 * no `gc` or `maintenance` after a fetch.
 */
const SAFE_CONFIG = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
]

/** A git step failed. The message is one line for the owner. */
export class WorktreeGitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "WorktreeGitError"
  }
}

type Done = { code: number; out: string; err: string }

/** The last line of the output of git, with no secret of a URL in it. */
export function lastLine(text: string): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
  return (lines.at(-1) ?? "").replace(/(\w+:\/\/)[^/@\s]+@/g, "$1")
}

export async function git(
  folder: string,
  args: readonly string[],
  limitMs = LOCAL_LIMIT_MS,
): Promise<Done> {
  try {
    const done = await runLimited(["git", ...SAFE_CONFIG, ...args], {
      limitMs,
      cwd: folder,
      output: "pipe",
      tailBytes: OUTPUT_TAIL_BYTES,
      env: {
        ...process.env,
        // A runner started from another checkout must not take its
        // repository or object store.
        GIT_DIR: undefined,
        GIT_COMMON_DIR: undefined,
        GIT_WORK_TREE: undefined,
        GIT_INDEX_FILE: undefined,
        GIT_OBJECT_DIRECTORY: undefined,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
        GIT_TERMINAL_PROMPT: "0",
        // The Git Credential Manager opens no window.
        GCM_INTERACTIVE: "never",
        LC_ALL: "C",
      },
    })
    return done
  } catch (error) {
    if (error instanceof TimeLimitReached) {
      throw new WorktreeGitError(
        `git ${args[0] ?? ""} took more than ${limitMs / 1000}s and stopped.`,
      )
    }
    if (error instanceof RunAborted) {
      throw new WorktreeGitError("The git call was stopped.")
    }
    throw new WorktreeGitError("git cannot start on this Mac.")
  }
}

/** Throws the last line of git when a call ended with a code that is not 0. */
function ok(done: Done, what: string): string {
  if (done.code === 0) return done.out
  const line = lastLine(done.err) || lastLine(done.out)
  throw new WorktreeGitError(
    line === "" ? `git ${what} ended with code ${done.code}.` : line,
  )
}

/**
 * The work tree of a folder and the main checkout of its repository, or
 * null when the folder is in no work tree: no repository, the git folder,
 * or a bare one. The main checkout is the first entry of `git worktree
 * list`. A bare main has no checkout, so the work tree of the folder
 * stands in for it.
 */
export async function repositoryOf(
  folder: string,
): Promise<{ top: string; main: string } | null> {
  const found = await git(folder, ["rev-parse", "--show-toplevel"])
  if (found.code !== 0) return null
  const top = found.out.trim()
  if (top === "") return null
  const list = await git(folder, ["worktree", "list", "--porcelain", "-z"])
  if (list.code !== 0) return { top, main: top }
  const fields = list.out.split("\0")
  const first = fields[0] ?? ""
  if (!first.startsWith("worktree ")) return { top, main: top }
  const bare = fields.slice(1).some((field, index, all) => {
    // The fields of the first entry end at the first empty field.
    if (all.slice(0, index).includes("")) return false
    return field === "bare"
  })
  return { top, main: bare ? top : first.slice("worktree ".length) }
}

/** The commit of a name, read in a folder, or null when it names none. */
export async function commitOf(
  folder: string,
  name: string,
): Promise<string | null> {
  const done = await git(folder, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${name}^{commit}`,
  ])
  const sha = done.out.trim()
  return done.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null
}

/** The HEAD commit of a folder. It throws when HEAD has no commit. */
export async function headOf(folder: string): Promise<string> {
  const sha = await commitOf(folder, "HEAD")
  if (sha === null) throw new WorktreeGitError("HEAD names no commit.")
  return sha
}

/** True when the repository has a local branch of this name. */
export async function branchExists(
  folder: string,
  branch: string,
): Promise<boolean> {
  const done = await git(folder, [
    "show-ref",
    "--verify",
    "--quiet",
    `refs/heads/${branch}`,
  ])
  return done.code === 0
}

async function hasOrigin(folder: string): Promise<boolean> {
  const done = await git(folder, ["config", "--get", "remote.origin.url"])
  return done.code === 0 && done.out.trim() !== ""
}

/**
 * The name of the default branch: the `HEAD` of `origin` as the last fetch
 * saw it, else `init.defaultBranch`, `main` or `master` when the branch
 * exists, else the branch of the main checkout. Null when none fits.
 */
async function defaultBranchOf(main: string): Promise<string | null> {
  const remote = await git(main, [
    "symbolic-ref",
    "--quiet",
    "refs/remotes/origin/HEAD",
  ])
  const prefix = "refs/remotes/origin/"
  const fromRemote = remote.out.trim()
  if (remote.code === 0 && fromRemote.startsWith(prefix)) {
    const name = fromRemote.slice(prefix.length)
    if (isGitName(name)) return name
  }
  const configured = await git(main, ["config", "--get", "init.defaultBranch"])
  const candidates = [configured.out.trim(), "main", "master"]
  for (const name of candidates) {
    if (name !== "" && isGitName(name) && (await branchExists(main, name))) {
      return name
    }
  }
  const head = await git(main, ["symbolic-ref", "--quiet", "--short", "HEAD"])
  const name = head.out.trim()
  return head.code === 0 && isGitName(name) ? name : null
}

/**
 * The commit of the base when the thread names none (runner spec 5.12):
 * `origin/<default branch>` after a fetch with a limit of 30s. With no
 * `origin`, or when the fetch fails, the local default branch, so the base
 * is still a commit that the owner had.
 */
export async function defaultBase(
  main: string,
  { fetchLimitMs = FETCH_LIMIT_MS }: { fetchLimitMs?: number } = {},
): Promise<string> {
  const name = await defaultBranchOf(main)
  if (name === null) {
    throw new WorktreeGitError("The repository has no default branch.")
  }
  if (await hasOrigin(main)) {
    const fetched = await git(
      main,
      ["fetch", "--no-tags", "--quiet", "origin", name],
      fetchLimitMs,
    ).catch(() => null)
    if (fetched?.code === 0) {
      const sha = await commitOf(main, `refs/remotes/origin/${name}`)
      if (sha !== null) return sha
    }
  }
  const sha = await commitOf(main, `refs/heads/${name}`)
  if (sha === null) {
    throw new WorktreeGitError(`The branch ${name} has no commit.`)
  }
  return sha
}

/**
 * `git worktree add` from the main checkout. A new branch starts at the
 * commit of the base, with no upstream: the count of commits to push stays
 * null until the branch is pushed. A branch that exists is checked out as
 * it is, with no `-b`.
 */
export async function addWorktree(input: {
  main: string
  folder: string
  branch: string
  /** The commit of the base, for a new branch. Null for a branch that exists. */
  base: string | null
}): Promise<void> {
  const { main, folder, branch, base } = input
  const args =
    base === null
      ? ["worktree", "add", folder, branch]
      : ["worktree", "add", "--no-track", "-b", branch, folder, base]
  ok(await git(main, args, ADD_LIMIT_MS), "worktree add")
}

/**
 * Takes back a worktree that the runner just made, for a create that was
 * refused after the first try: the folder, and the branch when the runner
 * made it. Nothing of the owner is in it yet.
 */
export async function removeWorktree(made: {
  main: string
  folder: string
  branch: string
  newBranch: boolean
}): Promise<void> {
  ok(
    await git(made.main, ["worktree", "remove", "--force", made.folder]),
    "worktree remove",
  )
  if (made.newBranch) {
    ok(
      await git(made.main, ["branch", "-D", "--end-of-options", made.branch]),
      "branch",
    )
  }
}

/**
 * The changes of a worktree (runner spec 5.12): the count of changed
 * files, the untracked ones too, and the count of commits ahead of the
 * upstream branch, null with no upstream.
 */
export async function changesOf(
  folder: string,
): Promise<{ changed: number; ahead: number | null }> {
  const status = ok(
    await git(folder, ["status", "--porcelain=v1", "-z", "--no-renames"]),
    "status",
  )
  const changed = status.split("\0").filter((record) => record !== "").length
  const counted = await git(folder, [
    "rev-list",
    "--count",
    "@{upstream}..HEAD",
  ])
  const ahead =
    counted.code === 0 && /^\d+$/.test(counted.out.trim())
      ? Number(counted.out.trim())
      : null
  return { changed, ahead }
}
