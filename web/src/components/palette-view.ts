// The items of the palette (desktop shell spec 5.11, issue 08): three
// groups, "Go to", then threads, then agents. Pure, so the palette reads
// it on each key press with no request: the thread search runs in the
// shared core (`searchThreads`).
import {
  bandLabelOf,
  repositoryLabel,
  searchThreads,
  titleOf,
  wordsOf,
  type ListThread,
} from "@jrnxf/agents/chat/client"
import {
  ArchiveIcon,
  InboxIcon,
  Maximize2Icon,
  type LucideIcon,
} from "lucide-react"

import { newThreadPage, screens, settingsScreen } from "@/components/nav"

import type { KeyId } from "@/lib/keys"

/** A "Go to" item that is not a route: the shell does it. */
export type PaletteAction = "full-list" | "needs-you" | "archived"

/** The routes of the "Go to" group (spec 5.15). */
export type GoToRoute =
  | (typeof screens)[keyof typeof screens]["to"]
  | typeof newThreadPage.to
  | typeof settingsScreen.to

export type GoTo = {
  id: string
  label: string
  icon: LucideIcon
  /** The row of the key table whose key the item shows. */
  key?: KeyId
} & ({ to: GoToRoute } | { action: PaletteAction })

/**
 * The "Go to" group, in its order (spec 5.11): the four of the owner's
 * mocks, the Workspace screens, the routes that left the sidebar, and last
 * the Archived view. The screens come from the one list of `nav.ts`. The
 * keys task (issue 11) takes this table over with the key table.
 */
export const goToTable: readonly GoTo[] = [
  {
    id: "full-list",
    label: "Full list of threads",
    icon: Maximize2Icon,
    action: "full-list",
  },
  { id: "needs-you", label: "Needs you", icon: InboxIcon, action: "needs-you" },
  screens.agents,
  { ...newThreadPage, key: "new-thread" },
  screens.machines,
  screens.usage,
  screens.repositories,
  { ...settingsScreen, key: "settings" },
  screens.runs,
  screens["known-issues"],
  screens.schedule,
  screens.tickets,
  {
    id: "archived",
    label: "Archived threads",
    icon: ArchiveIcon,
    action: "archived",
  },
]

/**
 * An item of the palette. `value` is its key; `label` is the text the field
 * shows when the item is picked.
 */
export type PaletteItem =
  | {
      kind: "go"
      value: string
      label: string
      goTo: GoTo
      hint: string | null
    }
  | {
      kind: "thread"
      value: string
      label: string
      thread: ListThread
      /** The repository label of the place, or null with none. */
      place: string | null
      hint: string | null
    }
  | {
      kind: "agent"
      value: string
      label: string
      agentId: string
      hint: string | null
    }

export type PaletteGroup = {
  value: "Go to" | "Threads" | "Agents"
  items: PaletteItem[]
  /** The matches past the cap that the group does not draw. */
  more: number
}

/**
 * The most threads the palette draws. The search reads every summary, and
 * the best matches show. With 200 threads and no cap, a key press took 24ms,
 * over one frame (issue 08). A last row names the rest.
 */
export const PALETTE_THREADS = 20

/** An agent of the hub, as the palette lists it. */
export type PaletteAgent = { id: string; description: string }

function holds(words: readonly string[], ...fields: string[]): boolean {
  const text = fields.join("\n").toLowerCase()
  return words.every((word) => text.includes(word))
}

/** The last row of a capped threads group: "12 more threads. Type to narrow." */
export function moreLabel(more: number): string {
  return `${more} more ${more === 1 ? "thread" : "threads"}. Type to narrow.`
}

/**
 * The groups of the palette for a query. An action with no handler hides
 * its item: the full list and the Archived view land in other issues. An
 * ended thread shows, with "Ended 2d" as its hint. An archived one does not:
 * the Archived view lists it (spec 5.17).
 */
export function paletteGroups(input: {
  query: string
  /** Each thread of the sources, archived and ended ones too. */
  threads: readonly ListThread[]
  agents: readonly PaletteAgent[]
  needsCount: number
  actions: ReadonlySet<PaletteAction>
  now: number
}): PaletteGroup[] {
  const words = wordsOf(input.query)
  const go: PaletteItem[] = goToTable
    .filter((goTo) => !("action" in goTo) || input.actions.has(goTo.action))
    .filter((goTo) => holds(words, goTo.label))
    .map((goTo) => ({
      kind: "go",
      value: `go:${goTo.id}`,
      label: goTo.label,
      goTo,
      hint:
        goTo.id === "needs-you" && input.needsCount > 0
          ? `${input.needsCount} waiting`
          : null,
    }))
  const found = searchThreads(
    input.threads.filter((thread) => !thread.summary.archived),
    input.query,
  )
  const threads: PaletteItem[] = found
    .slice(0, PALETTE_THREADS)
    .map((thread) => {
      const place = repositoryLabel(thread.summary.place) ?? null
      return {
        kind: "thread",
        value: `thread:${thread.source}:${thread.summary.id}`,
        label: titleOf(thread.summary),
        thread,
        place,
        hint:
          thread.summary.state === "ended"
            ? bandLabelOf(thread.summary, input.now).text
            : place,
      }
    })
  const agents: PaletteItem[] = input.agents
    .filter((agent) => holds(words, agent.id, agent.description))
    .map((agent) => ({
      kind: "agent",
      value: `agent:${agent.id}`,
      label: agent.id,
      agentId: agent.id,
      hint: agent.description === "" ? null : agent.description,
    }))
  const groups: PaletteGroup[] = [
    { value: "Go to", items: go, more: 0 },
    {
      value: "Threads",
      items: threads,
      more: Math.max(0, found.length - PALETTE_THREADS),
    },
    { value: "Agents", items: agents, more: 0 },
  ]
  return groups.filter((group) => group.items.length > 0)
}
