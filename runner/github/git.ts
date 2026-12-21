// The git calls of `pr.open` (tools for threads spec 5.5): the branch of the
// folder, its commits ahead of the base, and the push. git runs with the
// owner's own config and credentials, in its own process group, with a time
// limit, and with no prompt: the group has no terminal, and git asks no
// terminal for a password.
//
// The agent can write each file of its folder, `.git/config` and
// `.git/hooks/` too, with no approval, and `pr.open` is pre-approved. So no
// file of the folder may pick where the push goes, run a program, or reach a
// credential in another way than the owner's normal one:
// - `checkFolderConfig` refuses a folder whose local config sets a key that
//   moves the push or runs a program (the list is `REFUSED_KEYS`).
// - `checkPushUrls` checks each URL that the push goes to, after each
//   rewrite of the config, against the repository of the place.
// - Each call runs with `core.hooksPath=/dev/null`, and the push with
//   `--no-verify`, so no hook of the folder runs. The owner runs hooks with
//   a push in Bash, which asks for approval.
//
// Each value from an agent is checked first: a branch with `isBranchName`
// (no `-` first). A refspec starts with `HEAD:`, so it never reads as a
// flag. The push never forces: its refspec has no `+`, and no `--force`.
//
// The output of git never reaches the agent or a log: a remote URL can hold
// a token. Each failure is one sentence of the runner.
import {
  isBranchName,
  repositoryOfRemote,
  sameRepository,
  type Repository,
} from "./client"
import {
  RunAborted,
  runLimited,
  TimeLimitReached,
  type LimitedRun,
} from "./limited"

/** The time limit of a local git call, in ms. */
const LOCAL_LIMIT_MS = 10_000
/** The time limit of a fetch or a push, in ms. */
export const PUSH_LIMIT_MS = 120_000
/** The most output of git that the runner holds: git says little here. */
const OUTPUT_TAIL_BYTES = 65_536

/**
 * Config of each call. It wins over each file of the folder:
 * - no hook runs (`pre-push`, `reference-transaction`, `pre-auto-gc`);
 * - no file system monitor runs;
 * - no `gc` or `maintenance` runs after a fetch.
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

/**
 * The keys that `pr.open` refuses in the local config of the folder (and in
 * its worktree config), lowercase, as patterns of the whole name. Each one
 * moves the push or the fetch to another place, runs a program during a
 * push, a fetch or an `ls-remote`, or changes how git reaches a credential:
 * - where the push goes: `remote.origin.pushurl`, `url.*.insteadof`,
 *   `url.*.pushinsteadof`, `remote.origin.mirror`, `remote.origin.vcs` (a
 *   remote helper), `push.recursesubmodules` (pushes other repositories);
 * - a program: `core.sshcommand`, `core.gitproxy`, `core.askpass`,
 *   `core.fsmonitor`, `core.alternaterefscommand`,
 *   `remote.origin.receivepack`, `remote.origin.uploadpack`, `gpg.*` and
 *   `push.gpgsign` (a signed push runs `gpg.program`), `protocol.*` (the
 *   `ext::` transport runs a command);
 * - a credential: `credential.*`, `http.*` (a proxy with no TLS check reads
 *   the token), `remote.origin.proxy`;
 * - more config from a file that the check cannot see: `include.*`,
 *   `includeif.*`.
 */
const REFUSED_KEYS: readonly RegExp[] = [
  /^remote\.origin\.(pushurl|receivepack|uploadpack|mirror|vcs|proxy)$/,
  /^url\..*\.(insteadof|pushinsteadof)$/,
  /^core\.(sshcommand|gitproxy|askpass|fsmonitor|alternaterefscommand)$/,
  /^credential\./,
  /^http\./,
  /^gpg\./,
  /^push\.(gpgsign|recursesubmodules)$/,
  /^protocol\./,
  /^include\./,
  /^includeif\./,
]

export class GitError extends Error {
  constructor(sentence: string) {
    super(sentence)
    this.name = "GitError"
  }
}

async function git(
  folder: string,
  args: readonly string[],
  more: { limitMs?: number; signal?: AbortSignal } = {},
): Promise<LimitedRun> {
  const limitMs = more.limitMs ?? LOCAL_LIMIT_MS
  try {
    return await runLimited(["git", ...SAFE_CONFIG, ...args], {
      limitMs,
      cwd: folder,
      output: "pipe",
      tailBytes: OUTPUT_TAIL_BYTES,
      ...(more.signal === undefined ? {} : { signal: more.signal }),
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
    if (error instanceof RunAborted) {
      throw new GitError("The calling turn ended.")
    }
    throw new GitError("git cannot start in the folder of this thread.")
  }
}

/**
 * The branch that the folder has now, or null on a detached head. It
 * throws a `GitError` for a branch name outside the strict pattern.
 */
export async function currentBranch(folder: string): Promise<string | null> {
  const done = await git(folder, ["symbolic-ref", "--quiet", "--short", "HEAD"])
  if (done.code !== 0) return null
  const branch = done.out.trim()
  if (!isBranchName(branch)) {
    throw new GitError(
      "This branch name is not supported: use only letters, digits, `.`, `_`, `/`, `+` and `-`. Rename the branch with `git branch -m <name>`, then call open again.",
    )
  }
  return branch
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
 * Refuses a folder whose local or worktree config sets a key of
 * `REFUSED_KEYS`. It reads only the names, never a value: a value can hold
 * a token.
 */
export async function checkFolderConfig(folder: string): Promise<void> {
  const done = await git(folder, [
    "config",
    "--list",
    "--show-scope",
    "--name-only",
  ])
  if (done.code !== 0 || done.cut) {
    throw new GitError("git cannot read the config of the folder.")
  }
  for (const line of done.out.split("\n")) {
    const [scope = "", name = ""] = line.split("\t")
    if (scope !== "local" && scope !== "worktree") continue
    const key = name.toLowerCase()
    if (REFUSED_KEYS.some((pattern) => pattern.test(key))) {
      throw new GitError(
        `The git config of the folder sets ${name}, which can send the push elsewhere or run a program, so open does not push from it. Push and open the pull request yourself with git and gh.`,
      )
    }
  }
}

/**
 * Checks each URL that a push to `origin` goes to, after each rewrite of
 * the config, against the repository of the place.
 */
export async function checkPushUrls(
  folder: string,
  repository: Repository,
): Promise<void> {
  const done = await git(folder, [
    "remote",
    "get-url",
    "--push",
    "--all",
    "origin",
  ])
  const urls = done.out.split("\n").filter((line) => line.trim() !== "")
  const others = urls.filter((url) => {
    const of = repositoryOfRemote(url)
    return of === null || !sameRepository(of, repository)
  })
  if (done.code !== 0 || urls.length === 0 || others.length > 0) {
    throw new GitError(
      "A push to origin from this folder goes to another place than the repository of this thread. Push and open the pull request yourself with git and gh.",
    )
  }
}

/**
 * The count of commits of `HEAD` that the base branch on `origin` lacks.
 * It fetches the base first, so the count holds for the remote now.
 */
export async function commitsAhead(
  folder: string,
  base: string,
  signal?: AbortSignal,
): Promise<number> {
  if (!isBranchName(base)) throw new GitError("The base is not a branch name.")
  const fetched = await git(
    folder,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      "origin",
      `refs/heads/${base}`,
    ],
    { limitMs: PUSH_LIMIT_MS, ...(signal === undefined ? {} : { signal }) },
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
 * Refuses a push that would move a branch of the remote that is not the
 * upstream of the branch of the folder: a branch of someone else with the
 * same name.
 */
export async function checkRemoteBranch(
  folder: string,
  branch: string,
  signal?: AbortSignal,
): Promise<void> {
  if (!isBranchName(branch)) throw new GitError("The branch name is bad.")
  const ref = `refs/heads/${branch}`
  const listed = await git(folder, ["ls-remote", "--heads", "origin", ref], {
    limitMs: PUSH_LIMIT_MS,
    ...(signal === undefined ? {} : { signal }),
  })
  if (listed.code !== 0) {
    throw new GitError(
      "git could not list the branches of origin. Check that this Mac can reach the remote.",
    )
  }
  const exists = listed.out
    .split("\n")
    .some((line) => line.split("\t")[1]?.trim() === ref)
  if (!exists) return
  const upstream = await git(folder, [
    "for-each-ref",
    "--format=%(upstream:remotename)\t%(upstream:remoteref)",
    ref,
  ])
  if (upstream.code === 0 && upstream.out.trim() === `origin\t${ref}`) return
  throw new GitError(
    `The branch ${branch} exists on origin, and the branch of the folder does not track it, so a push would move a branch of someone else. Make a branch with another name with \`git switch -c <name>\`, then call open again.`,
  )
}

/**
 * Pushes `HEAD` to the branch of the same name on `origin`, and sets it as
 * the upstream. Never a force push, never a hook, never a tag or a
 * submodule.
 */
export async function pushBranch(
  folder: string,
  branch: string,
  signal?: AbortSignal,
) {
  if (!isBranchName(branch)) throw new GitError("The branch name is bad.")
  const done = await git(
    folder,
    [
      "push",
      "--porcelain",
      "--no-verify",
      "--no-signed",
      "--no-follow-tags",
      "--recurse-submodules=no",
      "--set-upstream",
      "origin",
      `HEAD:refs/heads/${branch}`,
    ],
    { limitMs: PUSH_LIMIT_MS, ...(signal === undefined ? {} : { signal }) },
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
