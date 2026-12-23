// The repository list of a runner and its trust marks (runner spec 5.11).
// The paths are on the socket only: `GET` and `POST /v1/repositories`,
// `PATCH` and `DELETE /v1/repositories/:id`. No command and no hub frame sets
// a mark (runner rule 9). Only the schemas live here. Each later field is
// optional (rule 7), so an older app reads the answer of a newer runner.
import { z } from "zod"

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

/** The body of `PATCH /v1/repositories/:id`: sets or takes back the mark. */
export const repositoryPatchSchema = z.looseObject({
  trust: z.boolean(),
})
export type RepositoryPatch = z.infer<typeof repositoryPatchSchema>
