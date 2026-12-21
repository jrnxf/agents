import {
  BlocksIcon,
  BotIcon,
  CalendarIcon,
  ChartNoAxesColumnIcon,
  CircleAlertIcon,
  ListIcon,
  ServerIcon,
  Settings2Icon,
  SquarePenIcon,
  TicketIcon,
  type LucideIcon,
} from "lucide-react"

/**
 * The screens that the "Go to" group of the palette lists (spec 5.11), by
 * id. The palette reads them from here, so the app keeps one list of
 * screens (app shape spec, row 24). Runs, Tickets, Known issues and Schedule
 * left the sidebar: the palette and an agent page reach them (spec 5.15).
 */
export const screens = {
  agents: { id: "agents", to: "/agents", label: "Agents", icon: BotIcon },
  machines: {
    id: "machines",
    to: "/machines",
    label: "Machines",
    icon: ServerIcon,
  },
  usage: {
    id: "usage",
    to: "/usage",
    label: "Usage",
    icon: ChartNoAxesColumnIcon,
  },
  repositories: {
    id: "repositories",
    to: "/repositories",
    label: "Repositories",
    icon: BlocksIcon,
  },
  runs: { id: "runs", to: "/runs", label: "Runs", icon: ListIcon },
  tickets: {
    id: "tickets",
    to: "/tickets",
    label: "Tickets",
    icon: TicketIcon,
  },
  "known-issues": {
    id: "known-issues",
    to: "/known-issues",
    label: "Known issues",
    icon: CircleAlertIcon,
  },
  schedule: {
    id: "schedule",
    to: "/schedule",
    label: "Schedule",
    icon: CalendarIcon,
  },
} as const satisfies Record<
  string,
  { id: string; to: string; label: string; icon: LucideIcon }
>

/** The new thread page (app shape spec 6.2). The app opens on it. */
export const newThreadPage = {
  id: "new-thread",
  to: "/",
  label: "New thread",
  icon: SquarePenIcon,
} as const

/** The settings page: ⌘, and the palette open it. */
export const settingsScreen = {
  id: "settings",
  to: "/settings",
  label: "Settings",
  icon: Settings2Icon,
} as const

/**
 * The Workspace screens (spec 5.12), in their order. The Workspace row of
 * the sidebar opens the last one the owner used, or Agents the first time.
 */
export const workspacePaths = [
  "/agents",
  "/machines",
  "/usage",
  "/repositories",
  "/settings",
] as const

export type WorkspacePath = (typeof workspacePaths)[number]

/** The Workspace screen of a path: its own, or the one of an agent page. */
export function workspaceOf(pathname: string): WorkspacePath | null {
  if (pathname.startsWith("/agents/")) return "/agents"
  if (pathname.startsWith("/repositories/")) return "/repositories"
  return workspacePaths.find((path) => path === pathname) ?? null
}
