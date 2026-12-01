// The GitHub event of the event watcher and the result of its runs (M2 spec
// 7). All of it is pure. It is not an agent, so it has no default export.

import { z } from "zod"

import type { AgentResult } from "@/platform/define"

// Only the fields that `failedSuite` reads. Each event of the GitHub App passes,
// such as a ping or a change of the installation, so `select` ignores it and
// the sender gets no error.
export const checkSuiteEvent = z.looseObject({
  action: z.string().optional(),
  check_suite: z
    .looseObject({
      id: z.number().int(),
      // Null for a push to a fork.
      head_branch: z.string().nullable(),
      head_sha: z.string(),
      before: z.string().nullish(),
      conclusion: z.string().nullable(),
      app: z.looseObject({ slug: z.string() }),
    })
    .optional(),
  repository: z.looseObject({ full_name: z.string() }).optional(),
})

const watcherInput = z.object({
  repository: z.string(),
  suiteId: z.number().int(),
  app: z.string(),
  branch: z.string(),
  headCommit: z.string(),
  commitBefore: z.string().nullable(),
  conclusion: z.enum(["failure", "timed_out"]),
  receivedAt: z.string(),
})

// GitHub gives the zero commit as the commit before the first push of a branch.
const zeroCommit = /^0+$/

/** The input of a run: all that the agent gets of the event. */
export type WatcherInput = z.infer<typeof watcherInput>

/**
 * The input of the run for a check suite that failed on a branch, else null
 * (M2 spec 7.1).
 */
export function failedSuite(
  event: string | null,
  body: unknown,
  receivedAt: Date
): WatcherInput | null {
  if (event !== "check_suite") return null
  const parsed = checkSuiteEvent.safeParse(body)
  if (!parsed.success) return null
  const { action, check_suite: suite, repository } = parsed.data
  if (action !== "completed" || !suite || !repository) return null
  const { conclusion, head_branch: branch } = suite
  if (conclusion !== "failure" && conclusion !== "timed_out") return null
  if (branch === null) return null
  return {
    repository: repository.full_name,
    suiteId: suite.id,
    app: suite.app.slug,
    branch,
    headCommit: suite.head_sha,
    commitBefore:
      suite.before == null || zeroCommit.test(suite.before)
        ? null
        : suite.before,
    conclusion,
    receivedAt: receivedAt.toISOString(),
  }
}

/** Reads the stored input of a run. It throws for any other value. */
export function readWatcherInput(input: unknown): WatcherInput {
  const parsed = watcherInput.safeParse(input)
  if (!parsed.success) {
    throw new Error("The input of the run is not a failed check suite.")
  }
  return parsed.data
}

/** The title of a run, and of its notification. */
export function watcherTitle(input: unknown): string {
  const { conclusion, branch, repository, app } = readWatcherInput(input)
  const what = conclusion === "timed_out" ? "Timed out" : "Failed"
  return `${what} check on ${branch} in ${repository} (${app})`
}

/** The fold labels of the result (M2 spec 7.2). */
export const foldLabels = {
  diagnosed: "diagnosed",
  repeat: "repeat",
  fixed: "fixed since",
} as const

// Spec 7.2 ties `notify` to the fold label: only a diagnosis notifies. The model
// still gives `notify`, but the label decides it, so a repeat never pushes and a
// new failure always does. A refine would turn a wrong pair into a run with no
// fold label and no push. `overwrite` keeps the JSON schema that the SDK gets.
export const watcherResult: z.ZodType<AgentResult> = z
  .object({
    sentence: z.string().trim().min(1),
    foldLabel: z.enum(foldLabels),
    notify: z.boolean(),
  })
  .overwrite((result) => ({
    ...result,
    notify: result.foldLabel === foldLabels.diagnosed,
  }))
