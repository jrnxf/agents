import { Link, Outlet, useRouterState } from "@tanstack/react-router"
import { BotIcon, PlusIcon, SearchIcon } from "lucide-react"
import * as React from "react"

import { useAgents, useRun } from "@/api/queries"
import { runStatusOf, startableAgents, toViewAgent } from "@/api/view"
import { HandoffDialogProvider } from "@/app/handoff-dialog-state"
import { LiveRunsProvider, useLive } from "@/app/live-runs"
import { StartDialogProvider, useStartDialog } from "@/app/start-dialog-state"
import { CommandMenu } from "@/components/command-menu"
import { HandoffDialog } from "@/components/handoff-dialog"
import { menuChord, screens, settingsScreen } from "@/components/nav"
import { usePushState } from "@/components/notifications-setting"
import { SectionLabel, SidebarSheetContext } from "@/components/page"
import { StatusIcon } from "@/components/run/status"
import { StartDialog } from "@/components/start-dialog"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Toaster } from "@/components/ui/toast"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { UsageNavLink } from "@/components/usage-ring"
import { cn } from "@/lib/utils"

const navRow =
  "group/nav flex h-8 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-[0.8125rem] outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-ring/50 data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium"

/**
 * False when the list has loaded and no agent can start by hand. The start
 * dialog would be empty then, so the controls that open it are off.
 */
function useCanStart(): boolean {
  const agents = useAgents().data
  return agents === undefined || startableAgents(agents).length > 0
}

/** The agent of the open page: the agent page, or the page of one of its runs. */
function useActiveAgent(pathname: string) {
  // The run page reads the same query, so this adds no request.
  const openRun = useRun(/^\/runs\/([^/]+)/.exec(pathname)?.[1])
  return /^\/agents\/([^/]+)/.exec(pathname)?.[1] ?? openRun.data?.run.agentId
}

function Sidebar({
  onSearch,
  onNavigate,
  className,
}: {
  onSearch: () => void
  /** Runs after a click on a link or on the plus button. */
  onNavigate?: () => void
  className?: string
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const activeAgent = useActiveAgent(pathname)
  const { openFor } = useStartDialog()
  const canStart = useCanStart()
  const live = useLive()
  const apiAgents = useAgents().data
  const agents = React.useMemo(
    () => (apiAgents ?? []).map(toViewAgent),
    [apiAgents],
  )
  const waiting = live.filter((r) => r.state === "waiting").length
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- it hears the clicks of its links, which are the controls
    <div
      data-slot="sidebar"
      className={cn("flex min-h-0 flex-col bg-sidebar", className)}
      onClick={(event) => {
        if ((event.target as Element).closest("a")) onNavigate?.()
      }}
    >
      <div className="flex h-14 shrink-0 items-center gap-2 pr-2 pl-4">
        <span className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <BotIcon className="size-4" />
        </span>
        <span className="text-sm font-semibold tracking-tight">agents</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Start a run"
                aria-keyshortcuts="N"
                data-slot="start-button"
                disabled={!canStart}
                className="ml-auto bg-background"
                onClick={() => {
                  onNavigate?.()
                  // On the page of an agent, the dialog opens on that agent.
                  openFor(activeAgent)
                }}
              />
            }
          >
            <PlusIcon />
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end">
            Start a run
            <Kbd>N</Kbd>
          </TooltipContent>
        </Tooltip>
      </div>
      <nav aria-label="Screens" className="flex shrink-0 flex-col gap-0.5 px-2">
        <button
          type="button"
          data-slot="search-row"
          aria-keyshortcuts={menuChord.aria}
          onClick={() => {
            onNavigate?.()
            onSearch()
          }}
          className="mb-1.5 flex h-8 w-full items-center gap-2 rounded-md border bg-background pr-1.5 pl-2 text-left text-[0.8125rem] text-muted-foreground outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:border-input dark:bg-input/30 dark:hover:bg-input/50"
        >
          <SearchIcon className="size-4" />
          Search
          <Kbd className="ml-auto">{menuChord.label}</Kbd>
        </button>
        {screens.map((screen) =>
          screen.id === "usage" ? (
            // The Usage row has its ring and its details on hover.
            <UsageNavLink
              key={screen.id}
              className={navRow}
              active={pathname === screen.to}
            />
          ) : (
            <Link
              key={screen.id}
              to={screen.to}
              data-nav={screen.id}
              data-active={pathname === screen.to}
              className={navRow}
            >
              <screen.icon className="size-4 text-muted-foreground" />
              {screen.label}
              {screen.id === "home" && waiting > 0 && (
                <span
                  data-slot="waiting-count"
                  className="ml-auto inline-flex h-5 items-center gap-1 rounded-full bg-attn-soft px-1.5 text-[0.6875rem] font-medium text-attn num"
                >
                  {waiting} {waiting === 1 ? "waits" : "wait"}
                </span>
              )}
            </Link>
          ),
        )}
      </nav>
      <SectionLabel className="mt-5 shrink-0 px-4">Agents</SectionLabel>
      <nav
        aria-label="Agents"
        className="mt-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3"
      >
        {apiAgents === undefined &&
          ["w-24", "w-28", "w-20", "w-26"].map((width) => (
            <div key={width} aria-hidden className={navRow}>
              <Skeleton className={cn("h-3", width)} />
            </div>
          ))}
        {apiAgents?.length === 0 && (
          <span className="px-2 py-1.5 text-[0.8125rem] text-muted-foreground">
            None
          </span>
        )}
        {agents.map((a) => {
          const own = live.filter((r) => r.agentId === a.id)
          // A run that waits for the owner shows before a run that works.
          const shown =
            own.find((r) => r.state === "waiting") ??
            own.find((r) => r.state === "running") ??
            own[0]
          return (
            <Link
              key={a.id}
              to="/agents/$agentId"
              params={{ agentId: a.id }}
              data-nav={a.id}
              data-active={activeAgent === a.id}
              data-live={shown?.state}
              className={cn(navRow, !a.setup && "text-muted-foreground")}
            >
              <span className="truncate font-mono text-xs">{a.id}</span>
              <span className="ml-auto flex shrink-0 items-center text-[0.6875rem] text-muted-foreground num">
                {shown ? (
                  <StatusIcon status={runStatusOf(shown.state)} />
                ) : a.missingEnv.length > 0 ? (
                  <span className="rounded-full border border-destructive/40 px-1.5 leading-4 text-destructive">
                    broken
                  </span>
                ) : (
                  !a.setup && (
                    <span className="rounded-full border px-1.5 leading-4">
                      not set up
                    </span>
                  )
                )}
              </span>
            </Link>
          )
        })}
      </nav>
      <div data-slot="sidebar-foot" className="shrink-0 border-t p-2">
        <Link
          to={settingsScreen.to}
          data-nav={settingsScreen.id}
          data-active={pathname === settingsScreen.to}
          className={navRow}
        >
          <settingsScreen.icon className="size-4 text-muted-foreground" />
          {settingsScreen.label}
        </Link>
      </div>
    </div>
  )
}

/** True when a key press belongs to a field, so it is text and not a command. */
function isTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  )
}

/** A dialog, a sheet, a menu or a list that takes the keys while it is open. */
const openLayer = "[role=dialog],[role=alertdialog],[role=menu],[role=listbox]"

function ShellBody() {
  // This browser posts its push subscription again on each page load, so
  // the row of the service stays the one of this browser.
  usePushState()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const activeAgent = useActiveAgent(pathname)
  const { state: startDialog, openFor } = useStartDialog()
  const canStart = useCanStart()
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const openSheet = React.useCallback(() => setSheetOpen(true), [])

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      // The chord of the menu works from a field too.
      if (menuChord.matches(event)) {
        if (startDialog.open) return
        event.preventDefault()
        setSheetOpen(false)
        setMenuOpen((open) => !open)
        return
      }
      if (event.key.toLowerCase() !== "n" || !canStart) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (isTextTarget(event.target)) return
      if (document.querySelector(openLayer) !== null) return
      event.preventDefault()
      openFor(activeAgent)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [activeAgent, canStart, openFor, startDialog.open])

  // The sheet is for a narrow window. It closes when the window gets wide.
  React.useEffect(() => {
    const wide = window.matchMedia("(min-width: 48rem)")
    const onChange = () => {
      if (wide.matches) setSheetOpen(false)
    }
    wide.addEventListener("change", onChange)
    return () => wide.removeEventListener("change", onChange)
  }, [])

  const openMenu = () => setMenuOpen(true)
  return (
    <SidebarSheetContext.Provider value={openSheet}>
      <div className="flex h-full min-w-0">
        <aside className="hidden w-58 shrink-0 border-r md:flex">
          <Sidebar onSearch={openMenu} className="w-full" />
        </aside>
        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent
          side="left"
          showCloseButton={false}
          data-slot="sidebar-sheet"
          className="gap-0 bg-sidebar data-[side=left]:w-64"
        >
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">
            The screens and the agents.
          </SheetDescription>
          <Sidebar
            onSearch={openMenu}
            onNavigate={() => setSheetOpen(false)}
            className="h-full"
          />
        </SheetContent>
      </Sheet>
      <CommandMenu open={menuOpen} onOpenChange={setMenuOpen} />
      <StartDialog />
      <HandoffDialog />
    </SidebarSheetContext.Provider>
  )
}

/** The sidebar and the page. The phone approval route has no shell. */
export function Shell() {
  return (
    <div className="h-dvh text-sm">
      <Toaster>
        <StartDialogProvider>
          <HandoffDialogProvider>
            <LiveRunsProvider>
              <ShellBody />
            </LiveRunsProvider>
          </HandoffDialogProvider>
        </StartDialogProvider>
      </Toaster>
    </div>
  )
}
