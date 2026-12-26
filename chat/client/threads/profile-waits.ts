// The run profiles that wait for the owner's approval (desktop shell spec
// 5.10, issue 21). They need the owner, as a thread that waits for an
// answer does, so they count in Needs you and lead its filter. The hub of
// the browser build gives the waits of its host beside the host threads
// (hub copy spec 5.14): in `GET /v1/threads` and as a `profiles` frame of
// its list stream.
//
// The chat wall keeps `chat/` from the types of the service, so the shape
// below holds only the fields that the app reads (`ApiProfileNeed` of
// `platform/http/api-types.ts`).
import { z } from "zod"

const profileWaitSchema = z.object({
  /** `owner/name`. */
  repository: z.string(),
  /** A state of a newer host reads as `invalid`: it still needs you. */
  state: z.enum(["valid", "invalid", "removed"]).catch("invalid"),
  /** The repository has an approved profile, so this one changes it. */
  changed: z.boolean().catch(false),
  since: z.string(),
})

/** A run profile that waits for the owner, from the host. */
export type ProfileWait = {
  repository: string
  state: z.infer<typeof profileWaitSchema>["state"]
  changed: boolean
  /** When the wait started, in ms, or null. */
  since: number | null
}

function msOf(text: string): number | null {
  const ms = Date.parse(text)
  return Number.isNaN(ms) ? null : ms
}

/**
 * The waits of a list that fit the schema, each repository once, newest
 * wait first. A wait with no time goes last. Anything else gives none.
 */
export function profileWaitsOf(items: unknown): ProfileWait[] {
  if (!Array.isArray(items)) return []
  const waits: ProfileWait[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const parsed = profileWaitSchema.safeParse(item)
    if (!parsed.success) continue
    const key = parsed.data.repository.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    waits.push({
      repository: parsed.data.repository,
      state: parsed.data.state,
      changed: parsed.data.changed,
      since: msOf(parsed.data.since),
    })
  }
  return waits.toSorted((a, b) => {
    if (a.since === b.since) return 0
    if (a.since === null) return 1
    if (b.since === null) return -1
    return b.since - a.since
  })
}
