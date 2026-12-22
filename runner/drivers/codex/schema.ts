// From `codex app-server generate-ts`, Codex CLI 0.167.1. Only the fields
// that the client reads. Never put the account or the full response in a log.
import { z } from "zod"

export const MIN_CODEX_VERSION = "0.167.1"

const id = z.union([z.number(), z.string()])
export const incoming = z.looseObject({
  method: z.string(),
  id: id.optional(),
  params: z.unknown().optional(),
})
export const response = z.looseObject({
  id,
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number(), message: z.string() }).optional(),
})

export const initialize = z.looseObject({ userAgent: z.string() })
export const accountRead = z.looseObject({
  account: z.looseObject({ type: z.string() }).nullable(),
  requiresOpenaiAuth: z.boolean(),
})
export const modelList = z.looseObject({
  data: z.array(
    z.looseObject({
      model: z.string(),
      displayName: z.string(),
      hidden: z.boolean(),
      isDefault: z.boolean(),
      supportedReasoningEfforts: z.array(
        z.looseObject({ reasoningEffort: z.string() }),
      ),
      defaultReasoningEffort: z.string(),
    }),
  ),
  nextCursor: z.string().nullish(),
})
const windowSchema = z.looseObject({
  usedPercent: z.number(),
  windowDurationMins: z.number().nullable(),
  resetsAt: z.number().nullable(),
})
export const rateLimitsRead = z.looseObject({
  rateLimits: z.looseObject({
    primary: windowSchema.nullable(),
    secondary: windowSchema.nullable(),
  }),
})
