import {
  Link,
  Outlet,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router"
import { SearchIcon } from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import {
  useAgents,
  useNeedsYouCount,
  useRun,
  useTicketQuestionCount,
} from "@/api/queries"
import { toViewAgent } from "@/api/view"
import { HandoffDialogProvider } from "@/app/handoff-dialog-state"
import { LiveRunsProvider, useLive } from "@/app/live-runs"
import { StartDialogProvider, useStartDialog } from "@/app/start-dialog-state"
import { CommandMenu } from "@/components/command-menu"
import { CredentialBanner } from "@/components/credential-banner"
import { HandoffDialog } from "@/components/handoff-dialog"
import {
  menuChord,
  newThreadPage,
  screens,
  settingsScreen,
  viewOfPath,
  type SidebarView,
} from "@/components/nav"
import { usePushState } from "@/components/notifications-setting"
import { SidebarSheetContext } from "@/components/page"
import {
  DashboardPanel,
  navRow,
  OrderMenu,
  SwapRow,
  ThreadPanel,
} from "@/components/sidebar-panels"
import { StartDialog } from "@/components/start-dialog"
import { Kbd } from "@/components/ui/kbd"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet"
import { Toaster } from "@/components/ui/toast"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { chord, shortcutKey } from "@/lib/shortcut"
import { cn } from "@/lib/utils"
import { appVersion } from "@/lib/version"

/**
 * The agent and the thread of the open page: the agent page, the thread page,
 * or the page of a run.
 */
function useOpenPage(pathname: string) {
  // The run page reads the same query, so this adds no request.
  const openRun = useRun(/^\/runs\/([^/]+)/.exec(pathname)?.[1])
  return {
    agent:
      /^\/agents\/([^/]+)/.exec(pathname)?.[1] ?? openRun.data?.run.agentId,
    thread:
      /^\/threads\/([^/]+)/.exec(pathname)?.[1] ?? openRun.data?.run.chain,
  }
}

/**
 * An element that can run a view transition of its own subtree. The DOM
 * types of TypeScript have only the one of the document.
 */
type ScopedTransitionRoot = HTMLElement & {
  startViewTransition?: (update: () => Promise<void>) => ViewTransition
}

/** The key of the last page of each view in this browser tab. */
const lastPagesKey = "agents:sidebar-last-pages"

/**
 * The page each swap label opens first: the new thread page and the Overview,
 * the first row of each view.
 */
const firstPages: Record<SidebarView, string> = {
  threads: newThreadPage.to,
  dashboard: screens[0]?.to ?? newThreadPage.to,
}

/** A path of this app, not a full URL or a path of another host. */
function isPage(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//")
  )
}

/** The path has a view of its own, so a swap can open it again. */
function hasView(pathname: string): boolean {
  return viewOfPath(pathname, "threads") === viewOfPath(pathname, "dashboard")
}

function readLastPages(): Record<SidebarView, string> {
  try {
    const kept = JSON.parse(
      sessionStorage.getItem(lastPagesKey) ?? "{}",
    ) as Partial<Record<SidebarView, unknown>> | null
    return {
      threads: keptPage(kept?.threads, "threads"),
      dashboard: keptPage(kept?.dashboard, "dashboard"),
    }
  } catch {
    return firstPages
  }
}

/**
 * A kept page, when its path still shows that view. A tab that kept `/` for
 * the dashboard, from when Home was at `/`, opens the Overview.
 */
function keptPage(value: unknown, view: SidebarView): string {
  if (!isPage(value)) return firstPages[view]
  const pathname = value.split(/[?#]/)[0] ?? value
  const other = view === "threads" ? "dashboard" : "threads"
  return viewOfPath(pathname, other) === view ? value : firstPages[view]
}

/**
 * The view of the sidebar and the last page of each view (app shape spec 4.2
 * and 6.3). The route gives the view. A swap shows the other view at once,
 * on the page it opens, even when that page has no view of its own yet.
 */
function useSidebarView(pathname: string, href: string) {
  const navigate = useNavigate()
  const router = useRouter()
  const [state, setState] = React.useState<{
    /** The view that showed before, for the settings page. */
    kept: SidebarView
    /**
     * The view of a swap, for the page it opened only. A still swap shows
     * the view at once.
     */
    swap: { href: string; view: SidebarView } | null
    /**
     * The view changes at once, with no motion. Only a swap by pointer turns
     * it off, and only the next change of the view turns it on again, so a
     * link during the motion does not cut it short.
     */
    still: boolean
    lastPages: Record<SidebarView, string>
    /** The page that `kept` and `lastPages` saw last. */
    seen: string | null
  }>(() => ({
    kept: "threads",
    swap: null,
    still: true,
    lastPages: readLastPages(),
    seen: null,
  }))
  const swap = state.swap?.href === href ? state.swap : null
  const view = swap?.view ?? viewOfPath(pathname, state.kept)
  // A new page: keep its view, and keep it as the last page of that view.
  // The settings page is no page of a view.
  if (state.seen !== href) {
    setState({
      kept: view,
      swap,
      // A change of the view that no swap made (a first paint, a link, a
      // browser back) shows at once.
      still: view === state.kept ? state.still : true,
      lastPages:
        pathname === settingsScreen.to || !hasView(pathname)
          ? state.lastPages
          : { ...state.lastPages, [view]: href },
      seen: href,
    })
  }

  React.useEffect(() => {
    try {
      sessionStorage.setItem(lastPagesKey, JSON.stringify(state.lastPages))
    } catch {
      // No storage: the last pages last until a reload.
    }
  }, [state.lastPages])

  const { lastPages } = state
  /** The view transition of a swap, while it runs. */
  const crossing = React.useRef<ViewTransition | null>(null)
  /**
   * Shows the other view. A swap by pointer moves the panels and cross-fades
   * the main area (spec 4.3). `still` changes the view at once, as a swap by
   * key does (G then D, or Enter on the swap row). `crossFade: false` keeps the panel motion but changes the page
   * at once, for the sheet, which lies over the main area.
   */
  const swapTo = React.useCallback(
    (
      to: SidebarView,
      {
        still = false,
        crossFade = true,
      }: { still?: boolean; crossFade?: boolean } = {},
    ) => {
      const target = lastPages[to]
      const main =
        document.querySelector<ScopedTransitionRoot>("[data-slot=main]")
      const update = () => {
        setState((s) => ({
          ...s,
          kept: to,
          swap: { href: target, view: to },
          still,
        }))
        return navigate({ href: target })
      }
      // A still swap during a cross-fade ends the fade, so a key shows no
      // motion in the main area either.
      if (still) crossing.current?.skipTransition()
      // A view transition scoped to the main area (index.css), so the
      // sidebar stays live and takes clicks. A transition of the document
      // takes every click for its 135ms. It starts in the click, so its
      // capture frame comes before the panels move. A swap by pointer during
      // a cross-fade changes the page under the fade that runs. A browser
      // with no scoped view transitions changes the page at once.
      if (
        still ||
        !crossFade ||
        target === href ||
        crossing.current !== null ||
        !main ||
        typeof main.startViewTransition !== "function"
      ) {
        void update()
        return
      }
      const transition = main.startViewTransition(() => {
        let done: Promise<void> = Promise.resolve()
        flushSync(() => {
          done = update()
        })
        return done
      })
      crossing.current = transition
      // The update waits for the load of the page. Until then the main area
      // shows its old snapshot and takes no clicks. A load that is slower
      // than the pending time of the router ends the fade, so the page
      // changes and shows its skeleton, as with no fade.
      const slow = setTimeout(
        () => transition.skipTransition(),
        // 1000 is the default of the router.
        router.options.defaultPendingMs ?? 1000,
      )
      const loaded = () => clearTimeout(slow)
      transition.updateCallbackDone.then(loaded, loaded)
      const clear = () => {
        if (crossing.current === transition) crossing.current = null
      }
      transition.finished.then(clear, clear)
    },
    [href, lastPages, navigate, router],
  )
  /**
   * Ends the cross-fade at once. The main area takes no clicks while it
   * fades, so a pointer that comes into it ends the fade, and its click
   * lands on the page.
   */
  const settle = React.useCallback(() => {
    crossing.current?.skipTransition()
  }, [])
  return { view, still: state.still, lastPages, swapTo, settle }
}

function Sidebar({
  view,
  still,
  lastPages,
  onSwap,
  onSearch,
  onNavigate,
  card = false,
  className,
}: {
  view: SidebarView
  /** True when a change of the view shows at once, with no motion. */
  still: boolean
  lastPages: Record<SidebarView, string>
  onSwap: (to: SidebarView, options: { still: boolean }) => void
  onSearch: () => void
  /** Runs after a click on a link. */
  onNavigate?: () => void
  /** The hover card of the thread rows. The narrow sheet has none. */
  card?: boolean
  className?: string
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const open = useOpenPage(pathname)
  const live = useLive()
  const apiAgents = useAgents().data
  const agents = React.useMemo(() => apiAgents?.map(toViewAgent), [apiAgents])
  const running = live.filter((r) => r.state === "running").length
  const needsYou = useNeedsYouCount()
  const questions = useTicketQuestionCount()
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- it hears the clicks of its links, which are the controls
    <div
      data-slot="sidebar"
      data-view={view}
      data-still={still || undefined}
      className={cn("flex min-h-0 flex-col bg-sidebar", className)}
      onClick={(event) => {
        // A swap stays in the sidebar, so the sheet stays open for it.
        if ((event.target as Element).closest("a:not([data-slot=swap-row])"))
          onNavigate?.()
      }}
    >
      {/* One top row: Search, the order menu of the threads, and New
          thread. No brand row. */}
      <div
        data-slot="sidebar-top"
        className="flex shrink-0 items-center gap-1 px-2 pt-2"
      >
        <button
          type="button"
          data-slot="search-row"
          aria-keyshortcuts={menuChord.aria}
          onClick={() => {
            onNavigate?.()
            onSearch()
          }}
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border bg-background pr-1.5 pl-2 text-left text-ui text-muted-foreground outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:border-input dark:bg-input/30 dark:hover:bg-input/50"
        >
          <SearchIcon className="size-4" />
          Search
          <Kbd className="ml-auto">{menuChord.label}</Kbd>
        </button>
        {/* The order menu of the threads hides in the Dashboard view. It
            keeps its place, so Search does not change width at a swap. */}
        <span
          className={cn("contents", view !== "threads" && "*:invisible")}
          inert={view !== "threads"}
        >
          <OrderMenu />
        </span>
        <Link
          to={newThreadPage.to}
          search={open.agent === undefined ? {} : { agent: open.agent }}
          state={{ startFocus: true }}
          data-slot="new-thread-row"
          data-active={pathname === newThreadPage.to}
          aria-label={newThreadPage.label}
          aria-keyshortcuts="N"
          title={`${newThreadPage.label} (N)`}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[active=true]:bg-sidebar-accent data-[active=true]:text-foreground dark:hover:bg-muted/50 [&_svg]:size-4"
        >
          <newThreadPage.icon />
        </Link>
      </div>
      {/* The two panels lie on top of each other and stay mounted, so a
          swap can move them (index.css). The one that is off is inert, so
          the keyboard and a screen reader skip it. */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          data-slot="thread-panel"
          data-sidebar-panel="threads"
          data-off={view !== "threads" || undefined}
          inert={view !== "threads"}
          className="absolute inset-0 flex flex-col"
        >
          <ThreadPanel
            activeThread={open.thread}
            card={card}
            onNavigate={onNavigate}
          />
        </div>
        {/* The sidebar background, so no thread shows through the
            dashboard while the two cross. */}
        <div
          data-slot="dashboard-panel"
          data-sidebar-panel="dashboard"
          data-off={view !== "dashboard" || undefined}
          inert={view !== "dashboard"}
          className="absolute inset-0 flex flex-col bg-sidebar"
        >
          <DashboardPanel
            pathname={pathname}
            activeAgent={open.agent}
            agents={agents}
            live={live}
          />
        </div>
      </div>
      <div
        data-slot="sidebar-foot"
        className="flex shrink-0 flex-col gap-0.5 border-t p-2"
      >
        <SwapRow
          view={view}
          hrefs={lastPages}
          needsYou={needsYou}
          questions={questions}
          running={running}
          onSwap={onSwap}
        />
        <Link
          to={settingsScreen.to}
          data-nav={settingsScreen.id}
          data-active={pathname === settingsScreen.to}
          className={navRow}
        >
          <settingsScreen.icon className="size-4 text-muted-foreground" />
          {settingsScreen.label}
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  data-slot="app-version"
                  className="ml-auto font-mono text-xs font-normal text-muted-foreground/70 num group-hover/nav:text-muted-foreground"
                />
              }
            >
              v{appVersion}
            </TooltipTrigger>
            <TooltipContent side="top" align="end">
              Running agents {appVersion}
            </TooltipContent>
          </Tooltip>
        </Link>
      </div>
    </div>
  )
}

function ShellBody() {
  // This browser posts its push subscription again on each page load, so
  // the row of the service stays the one of this browser.
  usePushState()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const href = useRouterState({ select: (s) => s.location.href })
  const activeAgent = useOpenPage(pathname).agent
  const sidebar = useSidebarView(pathname, href)
  const { state: startDialog } = useStartDialog()
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const openSheet = React.useCallback(() => setSheetOpen(true), [])
  // G then D swaps the view. It lives across renders, so a render between
  // the two keys does not lose the G.
  const [goChord] = React.useState(() => chord("g", "d"))
  const { view, swapTo, settle } = sidebar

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
      const key = shortcutKey(event)
      // The owner may press it many times a day, so it has no motion.
      if (goChord.press(key, event.timeStamp)) {
        event.preventDefault()
        swapTo(view === "threads" ? "dashboard" : "threads", { still: true })
        return
      }
      if (key !== "n") return
      event.preventDefault()
      // A key has no motion, so it ends a cross-fade that a click started.
      settle()
      // The new thread page, on the agent of an agent page, with the focus
      // in its form.
      void navigate({
        to: newThreadPage.to,
        search: activeAgent === undefined ? {} : { agent: activeAgent },
        state: { startFocus: true },
      })
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [activeAgent, goChord, navigate, settle, startDialog.open, swapTo, view])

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
          <Sidebar
            view={sidebar.view}
            still={sidebar.still}
            lastPages={sidebar.lastPages}
            onSwap={sidebar.swapTo}
            onSearch={openMenu}
            card
            className="w-full"
          />
        </aside>
        {/* The banner of the paused pools stays out of the main area, so it
            keeps still through the cross-fade of a swap. A pointer on it
            ends the fade too, as on the page. */}
        <div
          className="flex min-w-0 flex-1 flex-col"
          onPointerMove={sidebar.settle}
          onPointerDown={sidebar.settle}
        >
          <CredentialBanner />
          <main data-slot="main" className="min-h-0 min-w-0 flex-1">
            <Outlet />
          </main>
        </div>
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
            The threads, or the screens and the agents.
          </SheetDescription>
          <Sidebar
            view={sidebar.view}
            still={sidebar.still}
            lastPages={sidebar.lastPages}
            onSwap={(to, { still }) =>
              sidebar.swapTo(to, { still, crossFade: false })
            }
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
