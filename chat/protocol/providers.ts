import { z } from "zod"

/** One entry of GET /v1/providers (more drivers, section 5.7). */
export const providerInfoSchema = z.looseObject({
  id: z.string(),
  label: z.string(),
  kind: z.enum(["claude", "codex", "acp"]),
  ready: z.boolean(),
  reason: z.string().optional(),
  /**
   * Why the provider is not ready, for a client that acts on it: the CLI is
   * not installed, is signed out, is too old, or did not respond. A runner
   * before this field leaves it out. A value from a newer runner reads as
   * undefined, so the list still parses in an older app.
   */
  notReady: z
    .string()
    .optional()
    .pipe(
      z
        .enum(["not_installed", "signed_out", "outdated", "unresponsive"])
        .optional()
        .catch(undefined),
    ),
  models: z.array(
    z.looseObject({
      value: z.string(),
      label: z.string(),
      efforts: z.array(z.string()),
      defaultEffort: z.string().optional(),
    }),
  ),
  defaultModel: z.string(),
  modes: z.array(z.looseObject({ value: z.string(), label: z.string() })),
  defaultMode: z.string(),
})

export type ProviderInfo = z.infer<typeof providerInfoSchema>
