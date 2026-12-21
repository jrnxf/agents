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
 * The screens that the "Go to" group of the command menu lists, in its
 * order. The Workspace screens come first (desktop shell spec 5.12). Runs,
 * Tickets, Known issues and Schedule stay reachable from the menu and an
 * agent page (spec 5.15).
 */
export const screens: {
  id:
    | "agents"
    | "machines"
    | "usage"
    | "repositories"
    | "runs"
    | "tickets"
    | "known-issues"
    | "schedule"
  to:
    | "/agents"
    | "/machines"
    | "/usage"
    | "/repositories"
    | "/runs"
    | "/tickets"
    | "/known-issues"
    | "/schedule"
  label: string
  icon: LucideIcon
}[] = [
  { id: "agents", to: "/agents", label: "Agents", icon: BotIcon },
  { id: "machines", to: "/machines", label: "Machines", icon: ServerIcon },
  { id: "usage", to: "/usage", label: "Usage", icon: ChartNoAxesColumnIcon },
  {
    id: "repositories",
    to: "/repositories",
    label: "Repositories",
    icon: BlocksIcon,
  },
  { id: "runs", to: "/runs", label: "Runs", icon: ListIcon },
  { id: "tickets", to: "/tickets", label: "Tickets", icon: TicketIcon },
  {
    id: "known-issues",
    to: "/known-issues",
    label: "Known issues",
    icon: CircleAlertIcon,
  },
  { id: "schedule", to: "/schedule", label: "Schedule", icon: CalendarIcon },
]

/** The new thread page (app shape spec 6.2). The app opens on it. */
export const newThreadPage = {
  id: "new-thread",
  to: "/",
  label: "New thread",
  icon: SquarePenIcon,
} as const

/** The settings page: ⌘, and the command menu open it. */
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
