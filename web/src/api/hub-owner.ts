// The owner that the hub adds to the state of a copy (hub copy spec 5.12):
// the runner of the thread, its name and whether its line is open now. A
// runner leaves it out of its own state.
import {
  threadOwnerSchema,
  type ThreadOwner,
} from "@jrnxf/tiller/chat/protocol"

/** The owner in the state of a thread, or null when the state has none. */
export function ownerOfState(state: unknown): ThreadOwner | null {
  if (typeof state !== "object" || state === null) return null
  const parsed = threadOwnerSchema.safeParse(
    (state as { owner?: unknown }).owner,
  )
  return parsed.success ? parsed.data : null
}
