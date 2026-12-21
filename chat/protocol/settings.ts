// The settings of a runner (tools for threads spec 5.11): `GET /v1/settings`
// answers them whole, and `PATCH /v1/settings` takes a part of them. Only
// the schemas live here. Each later field is optional (rule 7), so an older
// app reads the answer of a newer runner.
import { z } from "zod"

/** The answer of `GET /v1/settings`. */
export const runnerSettingsSchema = z.looseObject({
  /**
   * Auto-fix is on for each pull request that the runner links from now on.
   * False by default.
   */
  autoFix: z.boolean(),
})
export type RunnerSettings = z.infer<typeof runnerSettingsSchema>

/**
 * The body of `PATCH /v1/settings`: the fields to change. A field that it
 * leaves out keeps its value.
 */
export const runnerSettingsPatchSchema = runnerSettingsSchema.partial()
export type RunnerSettingsPatch = z.infer<typeof runnerSettingsPatchSchema>
