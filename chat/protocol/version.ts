// The version of the chat protocol (thread protocol spec 5.10). A change
// that only adds an event type or an optional field keeps the version (spec
// rule 7). A change that breaks that rule takes the next number.
import { z } from "zod"

export const PROTOCOL_VERSION = 1

/**
 * The answer of `GET /v1/info`: what a source is, and which versions of
 * the protocol it speaks, from `versions.min` to `versions.max`.
 */
export const sourceInfoSchema = z.looseObject({
  kind: z.enum(["runner", "hub"]),
  id: z.string(),
  name: z.string(),
  versions: z
    .looseObject({
      min: z.number().int().positive(),
      max: z.number().int().positive(),
    })
    .refine((versions) => versions.min <= versions.max, {
      message: "versions.min must not be above versions.max",
    }),
})

export type SourceInfo = z.infer<typeof sourceInfoSchema>
