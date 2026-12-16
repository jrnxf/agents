// The defaults of a new thread: the agent, the model and the effort that the
// composer of the new thread page opens on. Settings sets each one, and "Last
// used" takes the choice of the last start. Both live in this browser, as the
// theme does.
import * as React from "react"

import { DEFAULT_EFFORT } from "@/api/run-pick"

import type { ApiAgent, Effort } from "@platform/http/api-types"

/** "auto" lets the router pick the model of the run (model pick spec 6). */
export const AUTO = "auto"

/** What Settings holds for each default. "last" takes the last start. */
export type ThreadDefaults = {
  agent: string
  model: string
  effort: Effort | "last"
}

/** The choices of the last start. */
type LastUsed = { agent?: string; model?: string; effort?: Effort }

const defaultsKey = "new-thread-defaults"
const lastKey = "new-thread-last"
const LAST = "last"
const initial: ThreadDefaults = { agent: LAST, model: LAST, effort: LAST }

function read<T extends object>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    const held: unknown = JSON.parse(raw)
    return typeof held === "object" && held !== null
      ? { ...fallback, ...held }
      : fallback
  } catch {
    // A blocked storage keeps the defaults.
    return fallback
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // The choice still holds for this page.
  }
}

const browser = typeof window !== "undefined"
let defaults: ThreadDefaults = browser ? read(defaultsKey, initial) : initial
let last: LastUsed = browser ? read<LastUsed>(lastKey, {}) : {}
const listeners = new Set<() => void>()
const notify = () => {
  for (const listener of listeners) listener()
}

if (browser) {
  // A change in another tab comes here too.
  window.addEventListener("storage", (event) => {
    if (event.key === defaultsKey) defaults = read(defaultsKey, initial)
    else if (event.key === lastKey) last = read<LastUsed>(lastKey, {})
    else return
    notify()
  })
}

export function setThreadDefault<K extends keyof ThreadDefaults>(
  key: K,
  value: ThreadDefaults[K],
) {
  defaults = { ...defaults, [key]: value }
  write(defaultsKey, defaults)
  notify()
}

/** Keeps the choices of a start, for the next "Last used". */
export function rememberStart(choice: {
  agent: string
  model: string
  effort: Effort | null
}) {
  last = {
    agent: choice.agent,
    model: choice.model,
    ...(choice.effort === null ? {} : { effort: choice.effort }),
  }
  write(lastKey, last)
  notify()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The defaults that Settings holds. */
export function useThreadDefaults(): ThreadDefaults {
  return React.useSyncExternalStore(
    subscribe,
    () => defaults,
    () => initial,
  )
}

function useLastUsed(): LastUsed {
  return React.useSyncExternalStore(
    subscribe,
    () => last,
    () => ({}),
  )
}

/** The ids that a "Last used" or a set default names, before a check. */
export function useWantedDefaults(): {
  agent: string | undefined
  model: string | undefined
  effort: Effort | undefined
} {
  const set = useThreadDefaults()
  const used = useLastUsed()
  return {
    agent: set.agent === LAST ? used.agent : set.agent,
    model: set.model === LAST ? used.model : set.model,
    effort: set.effort === LAST ? used.effort : set.effort,
  }
}

/**
 * The model that a new thread of this agent opens on: the wanted one when
 * the agent allows it, else Auto when the agent has a router, else the
 * default of the agent.
 */
export function openingModel(
  agent: Extract<ApiAgent, { kind: "agent" }>,
  wanted: string | undefined,
): string {
  if (wanted === AUTO && agent.modelPick) return AUTO
  if (wanted !== undefined && agent.models.includes(wanted)) return wanted
  return agent.modelPick ? AUTO : (agent.models[0] ?? agent.model)
}

/**
 * The effort that a new thread of this agent opens on: the wanted one when
 * the agent allows it, else the effort that claude uses with none.
 */
export function openingEffort(
  agent: Extract<ApiAgent, { kind: "agent" }>,
  wanted: Effort | undefined,
): Effort | null {
  if (wanted !== undefined && agent.efforts.includes(wanted)) return wanted
  return agent.efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : null
}
