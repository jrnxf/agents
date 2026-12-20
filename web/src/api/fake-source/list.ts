// The list of threads (protocol 5.8, thread screens issue 05 item 7):
// `GET /v1/threads` and `GET /v1/threads/events`. A `thread.update` with
// `archived` changes the summary through the log, so the change goes out on
// the events path as the runner sends it.
import { cursorOf, sse, stream, type FakeModule } from "./http"

import type { ListChange } from "./store"

function message(change: ListChange): string {
  return change.type === "thread"
    ? sse("thread", { type: "thread", summary: change.summary }, change.cursor)
    : sse(
        "thread.gone",
        { type: "thread.gone", thread: change.thread },
        change.cursor,
      )
}

export const listModule: FakeModule = {
  name: "list",
  handle(request, url, store) {
    if (request.method !== "GET") return null
    if (url.pathname === "/v1/threads") {
      return Response.json({ threads: store.summaries(), next: null })
    }
    if (url.pathname !== "/v1/threads/events") return null
    const { reset, changes } = store.listAfter(cursorOf(request, url))
    const first = [
      ...(reset ? [sse("reset", { type: "reset" })] : []),
      ...changes.map(message),
      sse("live", { type: "live" }),
    ]
    return stream(request, first, (send) =>
      store.subscribeList((change) => send(message(change))),
    )
  },
}
