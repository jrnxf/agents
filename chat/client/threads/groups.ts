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

/**
 * The groups in the order that the owner set on this device (app shape
 * issue 06). A group that the order does not name is new: it goes first,
 * in the order of its newest thread. A key of the order with no group
 * leaves no hole.
 */
export function orderGroups(
  groups: readonly ThreadGroup[],
  order: readonly string[],
): ThreadGroup[] {
  const at = new Map(order.map((key, index) => [key, index]))
  const fresh = groups.filter((group) => !at.has(group.key))
  const placed = groups
    .filter((group) => at.has(group.key))
    .toSorted((a, b) => (at.get(a.key) ?? 0) - (at.get(b.key) ?? 0))
  return [...fresh, ...placed]
}

/**
 * The order after the owner moves the group `key` to the index `to` of the
 * groups that show (`shown`, in their order). A group that does not show,
 * such as one that the "Needs you" filter hides, keeps its place.
 */
export function moveGroup(
  order: readonly string[],
  shown: readonly string[],
  key: string,
  to: number,
): string[] {
  if (!shown.includes(key)) return [...order]
  const moved = shown.filter((other) => other !== key)
  moved.splice(Math.max(0, Math.min(to, moved.length)), 0, key)
  const known = new Set(order)
  const inView = new Set(shown)
  const full = [...shown.filter((other) => !known.has(other)), ...order]
  let next = 0
  return full.map((other) => {
    if (!inView.has(other)) return other
    const kept = moved[next] ?? other
    next += 1
    return kept
  })
}
