// The git calls of `pr.open` (tools for threads spec 5.5): the branch of the
// folder, its commits ahead of the base, and the push. git runs with the
// owner's own config and credentials, in its own process group, with a time
// limit, and with no prompt: the group has no terminal, and git asks no
// terminal for a password.
//
// Each value from an agent is checked first: a branch with `isBranchName`
// (no `-` first). A refspec starts with `HEAD:`, so it never reads as a
// flag. The push never forces: its refspec has no `+`, and no `--force`.
//
// The output of git never reaches the agent or a log: a remote URL can hold
// a token. Each failure is one sentence of the runner.
import { isBranchName, repositoryOfRemote, type Repository } from "./client"
import { runLimited, TimeLimitReached, type LimitedRun } from "./limited"

/** The time limit of a local git call, in ms. */
const LOCAL_LIMIT_MS = 10_000
/** The time limit of a fetch or a push, in ms. A pre-push hook runs too. */
export const PUSH_LIMIT_MS = 120_000

export class GitError extends Error {
  constructor(sentence: string) {
    super(sentence)
    this.name = "GitError"
  }
}

async function git(
  folder: string,
  args: readonly string[],
  limitMs = LOCAL_LIMIT_MS,
): Promise<LimitedRun> {
  try {
    return await runLimited(["git", ...args], {
      limitMs,
      cwd: folder,
      output: "pipe",
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        // The Git Credential Manager opens no window.
        GCM_INTERACTIVE: "never",
        LC_ALL: "C",
      },
    })
  } catch (error) {
    if (error instanceof TimeLimitReached) {
      throw new GitError(`git took more than ${limitMs / 1000}s and stopped.`)
    }
    throw new GitError("git cannot start in the folder of this thread.")
  }
}

/** The branch that the folder has now, or null on a detached head. */
export async function currentBranch(folder: string): Promise<string | null> {
  const done = await git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"])
  const branch = done.out.trim()
  return done.code === 0 && isBranchName(branch) ? branch : null
}

/**
 * The GitHub repository of the `origin` remote as the config names it, or
 * null. Not `git remote get-url`: that applies `insteadOf`.
 */
export async function originRepository(
  folder: string,
): Promise<Repository | null> {
  const done = await git(folder, ["config", "--get", "remote.origin.url"])
  return done.code === 0 ? repositoryOfRemote(done.out) : null
}

/**
 * The count of commits of `HEAD` that the base branch on `origin` lacks.
 * It fetches the base first, so the count holds for the remote now.
 */
export async function commitsAhead(
  folder: string,
  base: string,
): Promise<number> {
  if (!isBranchName(base)) throw new GitError("The base is not a branch name.")
  const fetched = await git(
    folder,
    ["fetch", "--quiet", "--no-tags", "origin", `refs/heads/${base}`],
    PUSH_LIMIT_MS,
  )
  if (fetched.code !== 0) {
    throw new GitError(
      `git could not fetch the branch ${base} from origin. Check that it exists and that this Mac can reach the remote.`,
    )
  }
  const counted = await git(folder, ["rev-list", "--count", "FETCH_HEAD..HEAD"])
  const count = Number(counted.out.trim())
  if (counted.code !== 0 || !Number.isSafeInteger(count)) {
    throw new GitError("git could not count the commits of this branch.")
  }
  return count
}

/**
 * Pushes `HEAD` to the branch of the same name on `origin`, and sets it as
 * the upstream. Never a force push.
 */
export async function pushBranch(folder: string, branch: string) {
  if (!isBranchName(branch)) throw new GitError("The branch name is bad.")
  const done = await git(
    folder,
    [
      "push",
      "--porcelain",
      "--set-upstream",
      "origin",
      `HEAD:refs/heads/${branch}`,
    ],
    PUSH_LIMIT_MS,
  )
  if (done.code === 0) return
  const said = `${done.err}\n${done.out}`
  if (
    /\[rejected\]|non-fast-forward|fetch first|\[remote rejected\]/i.test(said)
  ) {
    throw new GitError(
      `The remote refused the push of ${branch}: it has commits that this branch lacks, or a rule of the repository blocks it. Pull or rebase, then call open again. The runner never forces a push.`,
    )
  }
  throw new GitError(
    "git push failed. Check that this Mac can push to origin with its own git credentials.",
  )
}
