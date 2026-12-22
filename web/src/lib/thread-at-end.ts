// Whether the open view of a thread shows its last entry: the view is at its
// end. The thread view sets it, and the seen mark of the shell reads it, so
// a thread counts as seen only when the owner sees its end (protocol 5.16).
import * as React from "react"

const atEnd = new Set<string>()
const listeners = new Set<() => void>()

export function setThreadAtEnd(thread: string, end: boolean): void {
  if (atEnd.has(thread) === end) return
  if (end) atEnd.add(thread)
  else atEnd.delete(thread)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useThreadAtEnd(thread: string | undefined): boolean {
  return React.useSyncExternalStore(
    subscribe,
    () => thread !== undefined && atEnd.has(thread),
    () => false,
  )
}
