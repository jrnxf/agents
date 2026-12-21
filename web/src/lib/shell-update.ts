// The update state of the app (desktop shell spec 5.21, issue 14), from the
// preload. In a browser there is no shell, so the state stays "none".
import * as React from "react"

import { shell } from "@/lib/shell"

import type { ShellApi, UpdateState } from "../../../desktop/contract"

type UpdateShell = Pick<ShellApi, "getUpdate" | "onUpdate" | "restartToUpdate">

const NONE: UpdateState = { state: "none" }

/** A store of the state, for useSyncExternalStore. */
export function makeUpdateStore(source: UpdateShell | undefined) {
  let state: UpdateState = NONE
  const listeners = new Set<() => void>()
  let started = false
  const set = (next: UpdateState) => {
    // The answer of getUpdate can come after a newer event. A ready update
    // stays ready, as in the main process.
    if (state.state === "ready") return
    state = next
    for (const listener of listeners) listener()
  }
  const start = () => {
    if (started || source === undefined) return
    started = true
    source.onUpdate(set)
    source.getUpdate().then(set, (error: unknown) => {
      console.warn(`[update] no state: ${String(error)}`)
    })
  }
  return {
    subscribe(listener: () => void) {
      start()
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: () => state,
  }
}

const store = makeUpdateStore(shell)

/** The update state of the app. */
export function useUpdateState(): UpdateState {
  return React.useSyncExternalStore(store.subscribe, store.snapshot, () => NONE)
}

/** Quits the app and puts the ready update in place. */
export function restartToUpdate(): void {
  shell?.restartToUpdate().catch((error: unknown) => {
    console.warn(`[update] no restart: ${String(error)}`)
  })
}
