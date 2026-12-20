// The groups of the list (desktop shell spec 5.7): one group for each
// repository of the places, so a folder with no repository has a group of
// its own. The screen names a group with the repository label of the thread
// screens (its issue 01, item 6) from the `place` of the group.
import type { ThreadPlace } from "../../protocol"
import type { ListThread } from "./join"

export type ThreadGroup = {
  /** The repository, else the folder, else "" for a place with neither. */
  key: string
  /** The place of the newest thread of the group, for its label. */
  place: ThreadPlace
  threads: ListThread[]
  count: number
}

/** The key of the group of a place. */
export function groupKey(place: ThreadPlace): string {
  return place.repository ?? place.folder ?? ""
}

/**
 * The threads by the repository of their place. The groups keep the order
 * of their newest thread, and each group keeps the order of the list.
 */
export function groupByPlace(threads: readonly ListThread[]): ThreadGroup[] {
  const groups = new Map<string, ThreadGroup>()
  for (const thread of threads) {
    const { place } = thread.summary
    const key = groupKey(place)
    const group = groups.get(key)
    if (group === undefined) {
      groups.set(key, { key, place, threads: [thread], count: 1 })
    } else {
      group.threads.push(thread)
      group.count += 1
    }
  }
  return [...groups.values()]
}
