// The worktree place (runner spec 5.12 and 5.15). A thread can run in a new
// git worktree of its repository. Each field is optional (rule 7): with no
// `worktree`, a thread runs in the folder of its place, as before.
import { z } from "zod"

/**
 * A branch or a base that a device names. It reaches `git` as an argument,
 * so the pattern is stricter than git: no `-` first (an option), no `/`
 * first (a path), no `..` (a range, or a path out of a folder), no `@{`, no
 * space, no control character, no part that starts with `.`, no `//`, no
 * `.lock` part and no `/` or `.` at the end. Letters, digits, `.`, `_`, `/`, `+` and `-` only.
 */
const GIT_NAME =
  /^(?![-/])(?!.*\.\.)(?!.*@\{)(?!.*\/\/)(?!.*(?:^|\/)\.)(?!.*\.lock(?:\/|$))(?!.*[/.]$)[A-Za-z0-9._/+-]{1,200}$/

/** True for a branch or a base name that the runner passes to git. */
export function isGitName(text: string): boolean {
  return GIT_NAME.test(text)
}

const gitNameSchema = z.string().refine(isGitName, {
  message:
    "Use a git name with letters, digits, `.`, `_`, `/`, `+` and `-` only, with no `-` first and no `..`.",
})

/**
 * The `worktree` of `thread.create`. `branch`: a branch that exists and is
 * not checked out elsewhere, or a new name. With none, the runner names one
 * `agents/<slug>-<4 hex>`. `base`: a commit or a ref. With none, the runner
 * uses `origin/<default branch>` after a fetch.
 */
export const worktreeRequestSchema = z.looseObject({
  branch: gitNameSchema.optional(),
  base: gitNameSchema.optional(),
})
export type WorktreeRequest = z.infer<typeof worktreeRequestSchema>

/**
 * The `worktree` of a place: the main checkout of the repository, and the
 * commit of the base. `base` is absent only when the first try failed
 * before git found the base.
 */
export const placeWorktreeSchema = z.looseObject({
  main: z.string(),
  base: z.string().optional(),
})
export type PlaceWorktree = z.infer<typeof placeWorktreeSchema>

/**
 * The `worktree` of a summary. `changed`: the count of changed files, the
 * untracked ones too. `ahead`: the count of commits to push, or null with
 * no upstream branch. `removed`: the folder is gone.
 */
export const worktreeChangesSchema = z.looseObject({
  changed: z.number().int().nonnegative(),
  ahead: z.number().int().nonnegative().nullable(),
  removed: z.boolean(),
})
export type WorktreeChanges = z.infer<typeof worktreeChangesSchema>

/** The `result` subtype of a first turn whose worktree git could not make. */
export const WORKTREE_FAILED = "worktree_failed"
