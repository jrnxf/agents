// The HTTP statuses that end a stream of the client: the session stream and
// the thread list both stop on one, and retry on any other.

/**
 * A 4xx will not change on a new try. 408 and 429 do, and so does a 5xx.
 */
export function isGoneStatus(status: number): boolean {
  if (status === 408 || status === 429) return false
  return status >= 400 && status < 500
}
