// The items of the palette (desktop shell spec 5.11, issue 08): three
// groups, "Go to", then threads, then agents. Pure, so the palette reads
// it on each key press with no request: the thread search runs in the
// shared core (`searchThreads`).
import {
  repositoryLabel,
  searchThreads,
  titleOf,
  type ListThread,
} from "@jrnxf/agents/chat/client"
import {
  ArchiveIcon,
  BlocksIcon,
  BotIcon,
  CalendarIcon,
  ChartNoAxesColumnIcon,
  CircleAlertIcon,
  InboxIcon,
  ListIcon,
  Maximize2Icon,
  ServerIcon,
  Settings2Icon,
  SquarePenIcon,
  TicketIcon,
  type LucideIcon,
} from "lucide-react"

import type { KeyId } from "@/lib/keys"

/** A "Go to" item that is not a route: the shell does it. */
export type PaletteAction = "full-list" | "needs-you" | "archived"

/** The routes of the "Go to" group (spec 5.15). */
export type GoToRoute =
  | "/"
  | "/agents"
  | "/machines"
  | "/usage"
  | "/repositories"
  | "/settings"
  | "/runs"
  | "/known-issues"
  | "/schedule"
  | "/tickets"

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
 * the Archived view. The keys task (issue 11) takes this table over with
 * the key table.
 */
export const goToTable: readonly GoTo[] = [
  {
    id: "full-list",
    label: "Full list of threads",
    icon: Maximize2Icon,
    action: "full-list",
  },
  { id: "needs-you", label: "Needs you", icon: InboxIcon, action: "needs-you" },
  { id: "agents", label: "Agents", icon: BotIcon, to: "/agents" },
  {
    id: "new-thread",
    label: "New thread",
    icon: SquarePenIcon,
    to: "/",
    key: "new-thread",
  },
  { id: "machines", label: "Machines", icon: ServerIcon, to: "/machines" },
  { id: "usage", label: "Usage", icon: ChartNoAxesColumnIcon, to: "/usage" },
  {
    id: "repositories",
    label: "Repositories",
    icon: BlocksIcon,
    to: "/repositories",
  },
  {
    id: "settings",
    label: "Settings",
    icon: Settings2Icon,
    to: "/settings",
    key: "settings",
  },
  { id: "runs", label: "Runs", icon: ListIcon, to: "/runs" },
  {
    id: "known-issues",
    label: "Known issues",
    icon: CircleAlertIcon,
    to: "/known-issues",
  },
  { id: "schedule", label: "Schedule", icon: CalendarIcon, to: "/schedule" },
  { id: "tickets", label: "Tickets", icon: TicketIcon, to: "/tickets" },
  {
    id: "archived",
    label: "Archived threads",
    icon: ArchiveIcon,
    action: "archived",
  },
]

export type PaletteItem =
  | { kind: "go"; value: string; goTo: GoTo; hint: string | null }
  | {
      kind: "thread"
      value: string
      thread: ListThread
      title: string
      hint: string | null
    }
  | { kind: "agent"; value: string; agentId: string; hint: string | null }

export type PaletteGroup = {
  value: "Go to" | "Threads" | "Agents"
  items: PaletteItem[]
}

/**
 * The most threads the palette draws. The search reads every summary, and
 * the best matches show: past this many rows a key press takes longer than
 * a frame with 200 threads (issue 08), and the full list is the place to
 * read each thread.
 */
export const PALETTE_THREADS = 20

/** An agent of the hub, as the palette lists it. */
export type PaletteAgent = { id: string; description: string }

function wordsOf(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

function holds(words: readonly string[], ...fields: string[]): boolean {
  const text = fields.join("\n").toLowerCase()
  return words.every((word) => text.includes(word))
}

/**
 * The groups of the palette for a query. An action with no handler hides
 * its item: the full list and the Archived view land in other issues.
 */
export function paletteGroups(input: {
  query: string
  threads: readonly ListThread[]
  agents: readonly PaletteAgent[]
  needsCount: number
  actions: ReadonlySet<PaletteAction>
}): PaletteGroup[] {
  const words = wordsOf(input.query)
  const go: PaletteItem[] = goToTable
    .filter((goTo) => !("action" in goTo) || input.actions.has(goTo.action))
    .filter((goTo) => holds(words, goTo.label))
    .map((goTo) => ({
      kind: "go",
      value: `go:${goTo.id}`,
      goTo,
      hint:
        goTo.id === "needs-you" && input.needsCount > 0
          ? `${input.needsCount} waiting`
          : null,
    }))
  const threads: PaletteItem[] = searchThreads(input.threads, input.query)
    .slice(0, PALETTE_THREADS)
    .map((thread) => ({
      kind: "thread",
      value: `thread:${thread.source}:${thread.summary.id}`,
      thread,
      title: titleOf(thread.summary),
      hint: repositoryLabel(thread.summary.place) ?? null,
    }))
  const agents: PaletteItem[] = input.agents
    .filter((agent) => holds(words, agent.id, agent.description))
    .map((agent) => ({
      kind: "agent",
      value: `agent:${agent.id}`,
      agentId: agent.id,
      hint: agent.description === "" ? null : agent.description,
    }))
  const groups: PaletteGroup[] = [
    { value: "Go to", items: go },
    { value: "Threads", items: threads },
    { value: "Agents", items: agents },
  ]
  return groups.filter((group) => group.items.length > 0)
}
