// The repository list of a runner and its trust marks (runner spec 5.11).
// The paths are on the socket only: `GET` and `POST /v1/repositories`,
// `PATCH` and `DELETE /v1/repositories/:id`. No command and no hub frame sets
// a mark (runner rule 9). Only the schemas live here. Each later field is
// optional (rule 7), so an older app reads the answer of a newer runner.
import { z } from "zod"

/** One step of a setup script: its name and its argv. */
export const setupStepSchema = z.looseObject({
  name: z.string(),
  run: z.array(z.string()),
})
export type SetupStep = z.infer<typeof setupStepSchema>

/**
 * The setup script of a repository (runner issue 30): the steps of
 * `.tiller/worktree.jsonc` in the folder, their hash, and whether the owner
 * approved that hash.
 */
export const repositorySetupSchema = z.looseObject({
  hash: z.string(),
  steps: z.array(setupStepSchema),
  approved: z.boolean(),
})
export type RepositorySetup = z.infer<typeof repositorySetupSchema>

/** One folder of the list, as `GET /v1/repositories` gives it. */
export const repositorySchema = z.looseObject({
  id: z.string(),
  /** The real path of the folder on the Mac. */
  folder: z.string(),
  /** The `owner/name` of its `origin` remote, or null. */
  repository: z.string().nullable(),
  /** The folder has a mark of its own. */
  trusted: z.boolean(),
  /** When the runner added it, in ms. */
  addedAt: z.number(),
  /** When the owner trusted it, in ms, or null with no mark. */
  trustedAt: z.number().nullable(),
  /** False when the folder is gone from the Mac. */
  exists: z.boolean(),
  /**
   * The setup script of the folder, or null with none (runner issue 30). An
   * older runner leaves it out.
   */
  setup: repositorySetupSchema.nullable().optional(),
})
export type Repository = z.infer<typeof repositorySchema>

/** The answer of `GET /v1/repositories`. */
export const repositoryListSchema = z.looseObject({
  repositories: z.array(repositorySchema),
})
export type RepositoryList = z.infer<typeof repositoryListSchema>

/**
 * The body of `POST /v1/repositories`. The folder must exist on the Mac.
 * `trust: true` sets the mark. The same folder again changes only the mark.
 */
export const repositoryAddSchema = z.looseObject({
  folder: z.string().min(1),
  trust: z.boolean(),
})
export type RepositoryAdd = z.infer<typeof repositoryAddSchema>

/**
 * The body of `PATCH /v1/repositories/:id`: sets or takes back the mark,
 * and approves the setup script by its hash (runner issue 30). The runner
 * refuses a hash that is not the hash of the file now.
 */
export const repositoryPatchSchema = z
  .looseObject({
    trust: z.boolean().optional(),
    setup: z.string().min(1).optional(),
  })
  .refine((body) => body.trust !== undefined || body.setup !== undefined)
export type RepositoryPatch = z.infer<typeof repositoryPatchSchema>
