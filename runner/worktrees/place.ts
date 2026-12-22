// The worktree place of a thread (runner spec 5.12): the plan of the folder
// and the branch, and the steps that make the worktree before the first
// turn starts. The driver makes nothing (spec rule 4).
//
// The plan holds only names that the runner made or that passed
// `isGitName`. A branch reaches the file system as one slug folder with no
// `/`, no `..` and no `.` first, so a name can never lead out of the
// worktree root. The folder must not exist: the runner never adopts a
// folder, a symlink or a worktree that it did not make.
import {
  isGitName,
  type PlaceWorktree,
  type ResultEvent,
  type WorktreeRequest,
  WORKTREE_FAILED,
} from "@jrnxf/agents/chat/protocol"
import { lstat, mkdir, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, isAbsolute, join, relative } from "node:path"

import { covers, realFolder } from "../repositories/path"
import {
  addWorktree,
  branchExists,
  commitOf,
  defaultBase,
  WorktreeGitError,
} from "./git"

/** The root of new worktrees, the owner's pick of question 7.3. */
export function defaultWorktreeRoot(): string {
  return join(homedir(), ".agents", "worktrees")
}

/** The prefix of a branch that the runner names. */
const BRANCH_PREFIX = "agents/"
const SLUG_MAX = 40
const NAME_TRIES = 5

/**
 * The slug of a branch name, from the first line of the first message:
 * lower case, `-` for each run of other characters, no `-` at the ends, at
 * most 40 characters. "thread" when nothing is left.
 */
export function slugOf(text: string): string {
  const slug = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SLUG_MAX)
    .replace(/^-+|-+$/g, "")
  return slug === "" ? "thread" : slug
}

/** A new branch name: `agents/<slug>-<4 hex>`. */
export function branchNameFor(
  firstLine: string,
  hex: () => string = randomHex,
): string {
  return `${BRANCH_PREFIX}${slugOf(firstLine)}-${hex()}`
}

function randomHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(2))
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

/**
 * The folder name of a branch: no `agents/` prefix, `-` for each `/`, and
 * only letters, digits, `.`, `_` and `-`, with no `.` first. One folder,
 * never a path.
 */
export function branchSlug(branch: string): string {
  const name = branch.startsWith(BRANCH_PREFIX)
    ? branch.slice(BRANCH_PREFIX.length)
    : branch
  const slug = name
    .replace(/\//g, "-")
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/^[.-]+/, "")
  return slug === "" ? "branch" : slug
}

/** The folder name of a repository, from its main checkout. */
function repositoryName(main: string): string {
  const name = basename(main)
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/^[.-]+/, "")
  return name === "" ? "repository" : name
}

/** What the runner needs to make the worktree of one thread. */
export type WorktreePlan = {
  /** The main checkout: the `projectConfigRoot` of the session. */
  main: string
  /** The folder of the new worktree. */
  folder: string
  /** The folder of the place inside the worktree, relative to it. */
  inside: string
  branch: string
  /** The base that the device named, a name that passed `isGitName`. */
  baseName?: string
  /** The commit of the base, once git found it. */
  baseCommit?: string
}

/** The row that a made worktree writes, as `StepWrite.worktree`. */
export type MadeWorktree = {
  main: string
  folder: string
  branch: string
  base: string
  /** The runner made the branch, so a refused create deletes it too. */
  newBranch: boolean
}

/** The folder of a worktree under the root, for a repository and a branch. */
export function worktreeFolder(
  root: string,
  main: string,
  branch: string,
): string {
  return join(root, repositoryName(main), branchSlug(branch))
}

/**
 * The plan of the worktree of a new thread. `top` is the work tree that
 * holds `folder`, so a folder inside the repository maps to the same folder
 * inside the worktree. A given branch is used as it is. A new name is one
 * that is not a branch yet.
 */
export async function planWorktree(input: {
  main: string
  top: string
  folder: string
  request: WorktreeRequest
  firstLine: string
  root: string
  hex?: () => string
}): Promise<WorktreePlan> {
  const { main, request, root } = input
  const top = realFolder(input.top) ?? input.top
  const inside = relative(top, input.folder)
  if (inside.startsWith("..") || isAbsolute(inside)) {
    throw new WorktreeGitError("The folder is not inside its repository.")
  }
  let branch = request.branch
  for (let tries = 0; branch === undefined && tries < NAME_TRIES; tries++) {
    const name = branchNameFor(input.firstLine, input.hex)
    if (!(await branchExists(main, name))) branch = name
  }
  if (branch === undefined) {
    throw new WorktreeGitError("The runner found no free branch name.")
  }
  // A command from the runner core in process skips the schema of the
  // protocol, so the names are checked here too.
  if (
    !isGitName(branch) ||
    (request.base !== undefined && !isGitName(request.base))
  ) {
    throw new WorktreeGitError(
      "The branch or the base is not a git name that the runner takes.",
    )
  }
  return {
    main,
    folder: worktreeFolder(root, main, branch),
    inside,
    branch,
    ...(request.base === undefined ? {} : { baseName: request.base }),
  }
}

/**
 * The plan again, from the place of a thread whose worktree is not made
 * yet: after a runner restart, before a retry. Null when the place does not
 * fit the plan (a folder outside the worktree folder).
 */
export function planFromPlace(input: {
  folder: string
  branch: string
  worktree: PlaceWorktree
  request: WorktreeRequest | undefined
  root: string
}): WorktreePlan | null {
  const { worktree, branch, root } = input
  if (!isGitName(branch)) return null
  const folder = worktreeFolder(root, worktree.main, branch)
  if (!covers(folder, input.folder)) return null
  const baseName = input.request?.base
  return {
    main: worktree.main,
    folder,
    inside: relative(folder, input.folder),
    branch,
    ...(baseName === undefined ? {} : { baseName }),
    ...(worktree.base === undefined ? {} : { baseCommit: worktree.base }),
  }
}

/** The folder of the place inside the worktree. */
export function placeFolder(plan: WorktreePlan): string {
  return plan.inside === "" ? plan.folder : join(plan.folder, plan.inside)
}

/**
 * The commit of the base: the one that a try before found, the commit of
 * the base that the device named, or the default branch after a fetch.
 */
async function baseOf(
  plan: WorktreePlan,
  fetchLimitMs: number | undefined,
): Promise<string> {
  if (plan.baseCommit !== undefined) return plan.baseCommit
  if (plan.baseName !== undefined) {
    const sha = await commitOf(plan.main, plan.baseName)
    if (sha === null) {
      throw new WorktreeGitError(`The base ${plan.baseName} names no commit.`)
    }
    return sha
  }
  return defaultBase(
    plan.main,
    fetchLimitMs === undefined ? {} : { fetchLimitMs },
  )
}

/**
 * Makes the worktree of a plan (runner spec 5.12). A branch that exists is
 * checked out as it is. Else a new branch starts at the commit of the base.
 * It throws a `WorktreeGitError` with one line for the owner, and keeps the
 * commit of the base in the plan, so a retry uses the same commit.
 */
export async function makeWorktree(
  plan: WorktreePlan,
  options: { fetchLimitMs?: number } = {},
): Promise<MadeWorktree> {
  const exists = await branchExists(plan.main, plan.branch)
  let base: string
  if (exists) {
    const sha = await commitOf(plan.main, `refs/heads/${plan.branch}`)
    if (sha === null) {
      throw new WorktreeGitError(`The branch ${plan.branch} has no commit.`)
    }
    base = sha
  } else {
    base = await baseOf(plan, options.fetchLimitMs)
  }
  plan.baseCommit = base

  // The parent folder is the runner's. The worktree folder must not exist
  // in any form: no folder, no file and no symlink.
  const parent = join(plan.folder, "..")
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const realParent = await realpath(parent)
  const folder = join(realParent, basename(plan.folder))
  const found = await lstat(folder).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false
      throw new WorktreeGitError(`The runner cannot read ${folder}.`)
    },
  )
  if (found) throw new WorktreeGitError(`The folder ${folder} exists.`)

  await addWorktree({
    main: plan.main,
    folder,
    branch: plan.branch,
    base: exists ? null : base,
  })

  // A folder of the place that the branch does not have yet is made. A
  // symlink in the branch must not lead the place out of the worktree.
  if (plan.inside !== "") {
    const inside = join(folder, plan.inside)
    await mkdir(inside, { recursive: true }).catch(() => undefined)
    const real = realFolder(inside)
    if (real === null || !covers(folder, real)) {
      throw new WorktreeGitError(
        `The folder ${plan.inside} leads out of the worktree.`,
      )
    }
  }
  return {
    main: plan.main,
    folder,
    branch: plan.branch,
    base,
    newBranch: !exists,
  }
}

/** The one line of a failed step, for the `result` and the log. */
export function failureLine(error: unknown): string {
  if (error instanceof WorktreeGitError) return error.message
  return "The runner could not make the worktree."
}

/**
 * The `result` of a first turn whose worktree git could not make. Its
 * subtype is not a cut, so the turn reads as failed, and `turn.retry` runs
 * the steps again.
 */
export function worktreeFailedResult(line: string): ResultEvent {
  return {
    type: "result",
    status: "error",
    subtype: WORKTREE_FAILED,
    stopReason: null,
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    text: null,
    structuredOutput: null,
    errors: [line],
  }
}
