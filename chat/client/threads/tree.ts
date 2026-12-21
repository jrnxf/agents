// The list as a tree (thread tools spec 5.7): each child thread sits under
// its parent, and the children of one parent are in start order, oldest
// first. A child whose parent is not in the list (archived, ended, deleted,
// in another group, or out of the "Needs you" filter) sits at the top level,
// so no thread leaves the list for its parent.
import type { ListThread } from "./join"

/** A thread of the list, with the child threads under it. */
export type TreeNode = {
  thread: ListThread
  /** The children in the list, oldest start first. */
  children: TreeNode[]
}

/** The oldest start first. A thread with no entry goes last. */
function byStart(a: ListThread, b: ListThread): number {
  return (
    (a.summary.firstAt ?? Number.POSITIVE_INFINITY) -
    (b.summary.firstAt ?? Number.POSITIVE_INFINITY)
  )
}

/**
 * The threads as a tree. The top level keeps the order of `threads`. A
 * thread whose parent is in `threads` sits under it. A loop of parents (no
 * runner makes one) breaks at the first thread of the loop in the list, so
 * each thread shows once.
 */
export function threadTree(threads: readonly ListThread[]): TreeNode[] {
  const ids = new Set(threads.map((thread) => thread.summary.id))
  const childrenOf = new Map<string, ListThread[]>()
  for (const thread of threads) {
    const { parent } = thread.summary
    if (parent === undefined || !ids.has(parent)) continue
    const kids = childrenOf.get(parent)
    if (kids === undefined) childrenOf.set(parent, [thread])
    else kids.push(thread)
  }
  const placed = new Set<string>()
  const nodeOf = (thread: ListThread): TreeNode => {
    placed.add(thread.summary.id)
    const kids = (childrenOf.get(thread.summary.id) ?? [])
      .filter((kid) => !placed.has(kid.summary.id))
      .toSorted(byStart)
    for (const kid of kids) placed.add(kid.summary.id)
    return { thread, children: kids.map(nodeOf) }
  }
  const roots: TreeNode[] = []
  for (const thread of threads) {
    const { parent } = thread.summary
    if (parent === undefined || !ids.has(parent)) roots.push(nodeOf(thread))
  }
  // The threads of a loop of parents: none of them has a root above it.
  for (const thread of threads) {
    if (!placed.has(thread.summary.id)) roots.push(nodeOf(thread))
  }
  return roots
}

/** The ids of the tree in the order of the rows, without the children of a folded parent. */
export function treeRowIds(
  nodes: readonly TreeNode[],
  folded: ReadonlySet<string>,
): string[] {
  return nodes.flatMap((node) => {
    const id = node.thread.summary.id
    return folded.has(id) ? [id] : [id, ...treeRowIds(node.children, folded)]
  })
}
