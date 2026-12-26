// The writes of a host thread (hub copy spec 5.14). The hub lists each host
// thread in `GET /v1/threads`, as a summary with `runner: "host"`, so the
// app reads one list. The host keeps the snooze, the seen mark, the title
// and the settle of a host thread, so a write goes to the host API, at the
// base URL of the hub source: the service of the browser build is the hub.
// A host thread opens in the run page, on the host paths, until the host
// runner spec.
import { sourceUrl, SourceError, type Fetch } from "./wire"

// The runner name of a host thread. It lives in the protocol now, and the
// client package keeps its old export.
export { HOST_RUNNER } from "../../protocol"

function hostRefusal(response: Response): SourceError {
  return new SourceError(
    response.status,
    `http_${response.status}`,
    `The host answered ${response.status}.`,
  )
}

/**
 * Snoozes a host thread until a time, or wakes it with null: the host API
 * keeps the snooze of a host thread (spec 5.17).
 */
export async function writeHostSnooze(
  fetch: Fetch,
  base: string,
  thread: string,
  until: number | null,
): Promise<void> {
  const url = sourceUrl(
    base,
    `/api/threads/${encodeURIComponent(thread)}/snooze`,
  )
  const response =
    until === null
      ? await fetch(url, { method: "DELETE" })
      : await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ until: new Date(until).toISOString() }),
        })
  if (!response.ok) throw hostRefusal(response)
}

/**
 * Marks a host thread as seen: a failed thread then leaves "needs you" on
 * the host too, for each tab and device that reads it.
 */
export async function writeHostSeen(
  fetch: Fetch,
  base: string,
  thread: string,
): Promise<void> {
  const response = await fetch(
    sourceUrl(base, `/api/threads/${encodeURIComponent(thread)}/seen`),
    { method: "POST" },
  )
  if (!response.ok) throw hostRefusal(response)
}

/** Names a host thread: `PUT /api/threads/:chain/title`, 1 to 60 characters. */
export async function writeHostTitle(
  fetch: Fetch,
  base: string,
  thread: string,
  title: string,
): Promise<void> {
  const response = await fetch(
    sourceUrl(base, `/api/threads/${encodeURIComponent(thread)}/title`),
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    },
  )
  if (!response.ok) throw hostRefusal(response)
}

/**
 * Dismisses a host thread (spec 5.17): `POST /api/threads/:chain/settle`.
 * The host refuses a thread that waits for an answer.
 */
export async function writeHostSettle(
  fetch: Fetch,
  base: string,
  thread: string,
): Promise<void> {
  const response = await fetch(
    sourceUrl(base, `/api/threads/${encodeURIComponent(thread)}/settle`),
    { method: "POST" },
  )
  if (!response.ok) throw hostRefusal(response)
}
