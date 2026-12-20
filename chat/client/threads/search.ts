// The search over the summaries (desktop shell spec 5.11): the title, the
// repository, the branch, the provider and the model. It runs in the core,
// with no request. A search of the text in the logs is a gap (spec 5.24).
import type { ThreadRow } from "./gaps"
import type { ListThread } from "./join"

/** The title of a summary, or "New thread" for one with none (thread screens 5.2). */
export function titleOf(summary: ThreadRow): string {
  const title = summary.title?.trim() ?? ""
  return title === "" ? "New thread" : title
}

function haystackOf(summary: ThreadRow): string {
  return [
    titleOf(summary),
    summary.place.repository ?? "",
    summary.place.folder ?? "",
    summary.place.branch ?? "",
    summary.provider,
    summary.model,
  ]
    .join("\n")
    .toLowerCase()
}

/**
 * The threads whose fields hold each word of the query, in their order. An
 * empty query keeps each thread.
 */
export function searchThreads(
  threads: readonly ListThread[],
  query: string,
): ListThread[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return [...threads]
  return threads.filter((thread) => {
    const haystack = haystackOf(thread.summary)
    return words.every((word) => haystack.includes(word))
  })
}
