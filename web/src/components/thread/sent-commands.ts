// The commands that this device sent to the mailbox of a hub (thread
// screens spec 5.10). The device keeps their ids in local storage, so the
// delivery line survives a reload. Another device has no ids, so it shows
// no line (spec 5.14). The composer writes here, and the turns read here.
import * as React from "react"

import type { SentCommand } from "@jrnxf/agents/chat/client"

const KEY = "agents.sent-commands.v1"

/** The most commands that a thread keeps: the oldest go first. */
const PER_THREAD = 100

type Store = Readonly<Record<string, readonly SentCommand[]>>

const NONE: readonly SentCommand[] = []

function isSent(value: unknown): value is SentCommand {
  if (typeof value !== "object" || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.command === "string" &&
    typeof v.draft === "string" &&
    typeof v.listed === "boolean" &&
    (v.queuedAt === undefined || typeof v.queuedAt === "number")
  )
}

function read(): Store {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}")
    if (typeof raw !== "object" || raw === null) return {}
    return Object.fromEntries(
      Object.entries(raw).map(([thread, list]) => [
        thread,
        Array.isArray(list) ? list.filter(isSent) : [],
      ]),
    )
  } catch {
    // No storage (a private window), or a value that is not JSON.
    return {}
  }
}

let store: Store | null = null
const listeners = new Set<() => void>()

function current(): Store {
  store ??= read()
  return store
}

function write(thread: string, list: readonly SentCommand[]) {
  const next = { ...current() }
  if (list.length === 0) delete next[thread]
  else next[thread] = list.slice(-PER_THREAD)
  store = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // The line still shows until the page reloads.
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Keeps a command that the hub took into its mailbox. */
export function keepSent(thread: string, sent: SentCommand) {
  const list = current()[thread] ?? NONE
  write(thread, [...list.filter((s) => s.command !== sent.command), sent])
}

/** Marks the commands that a `session` frame listed in the mailbox. */
export function markListed(thread: string, commands: readonly string[]) {
  const list = current()[thread] ?? NONE
  if (!list.some((s) => !s.listed && commands.includes(s.command))) return
  write(
    thread,
    list.map((s) =>
      !s.listed && commands.includes(s.command) ? { ...s, listed: true } : s,
    ),
  )
}

/**
 * Marks the drafts that a `session` frame first listed in the queue, with
 * the time, for "Taken by the Mac".
 */
export function markQueued(
  thread: string,
  drafts: readonly string[],
  at: number,
) {
  const list = current()[thread] ?? NONE
  const fresh = (s: SentCommand) =>
    s.queuedAt === undefined && drafts.includes(s.draft)
  if (!list.some(fresh)) return
  write(
    thread,
    list.map((s) => (fresh(s) ? { ...s, queuedAt: at } : s)),
  )
}

/** Forgets a command that this device took back: it shows no line. */
export function forgetSent(thread: string, command: string) {
  const list = current()[thread] ?? NONE
  write(
    thread,
    list.filter((s) => s.command !== command),
  )
}

/** The commands that this device sent to a thread. */
export function useSentCommands(thread: string | null): readonly SentCommand[] {
  return React.useSyncExternalStore(
    subscribe,
    () => (thread === null ? NONE : (current()[thread] ?? NONE)),
    () => NONE,
  )
}
