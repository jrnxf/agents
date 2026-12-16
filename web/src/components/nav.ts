import {
  CalendarIcon,
  ChartNoAxesColumnIcon,
  CircleAlertIcon,
  HouseIcon,
  ListIcon,
  ServerIcon,
  Settings2Icon,
  type LucideIcon,
} from "lucide-react"

/**
 * The screens, in the order of the sidebar. The sidebar and the "Go to" group
 * of the command menu both read this list.
 */
export const screens: {
  id: "home" | "runs" | "known-issues" | "schedule" | "machine" | "usage"
  to: "/" | "/runs" | "/known-issues" | "/schedule" | "/machine" | "/usage"
  label: string
  icon: LucideIcon
}[] = [
  { id: "home", to: "/", label: "Home", icon: HouseIcon },
  { id: "runs", to: "/runs", label: "Runs", icon: ListIcon },
  {
    id: "known-issues",
    to: "/known-issues",
    label: "Known issues",
    icon: CircleAlertIcon,
  },
  { id: "schedule", to: "/schedule", label: "Schedule", icon: CalendarIcon },
  { id: "machine", to: "/machine", label: "Machine", icon: ServerIcon },
  { id: "usage", to: "/usage", label: "Usage", icon: ChartNoAxesColumnIcon },
]

/**
 * The settings page. It sits at the foot of the sidebar and not in the list
 * of screens, as the owner opens it rarely. The command menu lists it too.
 */
export const settingsScreen = {
  id: "settings",
  to: "/settings",
  label: "Settings",
  icon: Settings2Icon,
} as const

const isMac =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad/i.test(navigator.platform)

/** The chord of the command menu: ⌘K on a Mac, Ctrl+K elsewhere. */
export const menuChord = {
  /** As the Search row shows it. */
  label: isMac ? "⌘K" : "Ctrl K",
  /** As `aria-keyshortcuts` names it. */
  aria: isMac ? "Meta+K" : "Control+K",
  matches: (event: KeyboardEvent) =>
    event.key.toLowerCase() === "k" &&
    !event.altKey &&
    !event.shiftKey &&
    (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey),
}

/** The two views of the sidebar (app shape spec 4.1). */
export type SidebarView = "threads" | "dashboard"

/**
 * The view of the sidebar on a path (app shape spec 4.2). A thread and a run
 * show the threads. The screens and an agent show the dashboard. The settings
 * page, and any path with no view, keep the view that showed before.
 */
export function viewOfPath(pathname: string, before: SidebarView): SidebarView {
  if (/^\/(threads|runs)\/[^/]+/.test(pathname)) return "threads"
  if (pathname.startsWith("/agents/")) return "dashboard"
  if (screens.some((screen) => screen.to === pathname)) return "dashboard"
  return before
}
