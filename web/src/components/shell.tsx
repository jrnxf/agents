import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router"
import * as React from "react"

import { useRun } from "@/api/queries"
import { HandoffDialogProvider } from "@/app/handoff-dialog-state"
import { LiveRunsProvider } from "@/app/live-runs"
import { StartDialogProvider, useStartDialog } from "@/app/start-dialog-state"
import {
  ThreadListProvider,
  useHasHub,
  useRefreshHostThreads,
  useThreadList,
  useThreadListSnapshot,
} from "@/app/thread-list"
import { CredentialBanner } from "@/components/credential-banner"
import { useFullList } from "@/components/full-list"
import { HandoffDialog } from "@/components/handoff-dialog"
import {
  newThreadPage,
  settingsScreen,
  workspaceOf,
  workspacePaths,
  type WorkspacePath,
} from "@/components/nav"
import { usePushState } from "@/components/notifications-setting"
import { SidebarHiddenContext, SidebarSheetContext } from "@/components/page"
import { Palette, type PaletteActions } from "@/components/palette"
import { MarkHubContext } from "@/components/repo-mark"
import { useRunnerSlots } from "@/components/runner-state"
import { StartDialog } from "@/components/start-dialog"
import { needsYouChord, ThinSidebar } from "@/components/thin-sidebar"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet"
import { Toaster } from "@/components/ui/toast"
import { UpdateRow } from "@/components/update-row"
import { WIDE_QUERY } from "@/hooks/use-media-query"
import { keyRow, matchesChord } from "@/lib/keys"
import { shell } from "@/lib/shell"
import { isTextTarget, openLayer, shortcutKey } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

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

/** A value of this device, read before the first paint, so nothing moves. */
function readKept(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeKept(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // No storage: the value lasts until a reload.
  }
}

const HIDDEN_KEY = "agents:sidebar-hidden"
const WORKSPACE_KEY = "agents:workspace-last"

/** The sidebar that ⌘B hides on a wide window, kept on this device. */
function useSidebarHidden() {
  const [hidden, setHidden] = React.useState(
    () => readKept(HIDDEN_KEY) === "true",
  )
  const set = React.useCallback((next: boolean) => {
    setHidden(next)
    writeKept(HIDDEN_KEY, String(next))
  }, [])
  return { hidden, set }
}

/**
 * The Workspace screen that the Workspace row opens: the last one the owner
 * used, or Agents the first time (spec 5.12).
 */
function useLastWorkspace(pathname: string): WorkspacePath {
  const open = workspaceOf(pathname)
  const [last, setLast] = React.useState<WorkspacePath>(() => {
    const kept = readKept(WORKSPACE_KEY)
    return workspacePaths.find((path) => path === kept) ?? "/agents"
  })
  if (open !== null && open !== last) setLast(open)
  React.useEffect(() => {
    writeKept(WORKSPACE_KEY, last)
  }, [last])
  return last
}

/**
 * The owner saw the open thread of this Mac up to its last entry. A host
 * thread keeps the seen mark of its run page.
 */
function useMarkSeen(thread: string | undefined) {
  const list = useThreadList()
  const snapshot = useThreadListSnapshot()
  const open =
    thread === undefined
      ? undefined
      : snapshot.threads.find((row) => row.summary.id === thread)
  const seq = open?.summary.seq
  const local = open !== undefined && open.place !== "host"
  React.useEffect(() => {
    if (thread === undefined || !local || seq === undefined) return
    list.markSeen(thread).catch(() => {
      // The local mark is kept. Only a source write can fail.
    })
  }, [list, local, seq, thread])
}

/**
 * The list hears of the open thread: its page stream counts in the cap of
 * the tail streams, and it gets no tail stream (spec 5.10).
 */
function useOpenThread(thread: string | undefined) {
  const list = useThreadList()
  React.useEffect(() => {
    list.setOpenThread(thread ?? null)
  }, [list, thread])
  React.useEffect(() => () => list.setOpenThread(null), [list])
}

/** The "Needs you" row that shows: the one of the sidebar or of the sheet. */
function visibleNeedsYouRow(): HTMLElement | null {
  const rows = document.querySelectorAll<HTMLElement>(
    '[data-slot="needs-you-row"]',
  )
  return [...rows].find((row) => row.checkVisibility()) ?? null
}

function ShellBody() {
  // This browser posts its push subscription again on each page load, so
  // the row of the service stays the one of this browser.
  usePushState()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const open = useOpenPage(pathname)
  const workspace = useLastWorkspace(pathname)
  const sidebar = useSidebarHidden()
  const hub = useHasHub()
  const { state: startDialog } = useStartDialog()
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [sheetOpen, setSheetOpen] = React.useState(false)
  // The "Needs you" filter of the sidebar and of the sheet: one state, so
  // the palette item sets it for both.
  const [needsOnly, setNeedsOnly] = React.useState(false)
  const openSheet = React.useCallback(() => setSheetOpen(true), [])
  useMarkSeen(open.thread)
  useOpenThread(open.thread)
  const fullList = useFullList()
  const { shrink: shrinkFullList } = fullList

  // Another page shrinks the full list: the page opens under it.
  const shownPath = React.useRef(pathname)
  React.useEffect(() => {
    if (shownPath.current === pathname) return
    shownPath.current = pathname
    shrinkFullList()
  }, [pathname, shrinkFullList])

  const hiddenValue = React.useMemo(
    () => ({ hidden: sidebar.hidden, show: () => sidebar.set(false) }),
    [sidebar],
  )

  React.useEffect(() => {
    const newThread = () =>
      void navigate({
        to: newThreadPage.to,
        search: open.agent === undefined ? {} : { agent: open.agent },
        state: { startFocus: true },
      })
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      // The keys with ⌘ work from a field too.
      if (matchesChord(event, keyRow("palette").chord)) {
        if (startDialog.open) return
        event.preventDefault()
        setSheetOpen(false)
        setMenuOpen((on) => !on)
        return
      }
      if (matchesChord(event, keyRow("new-thread").chord)) {
        event.preventDefault()
        newThread()
        return
      }
      if (matchesChord(event, keyRow("settings").chord)) {
        event.preventDefault()
        void navigate({ to: settingsScreen.to })
        return
      }
      if (matchesChord(event, keyRow("sidebar").chord)) {
        event.preventDefault()
        if (fullList.full) {
          fullList.shrink()
          return
        }
        sidebar.set(!sidebar.hidden)
        return
      }
      // The full list (issue 06): a wide window only. It shows the sidebar
      // that ⌘B hid.
      if (matchesChord(event, keyRow("full-list").chord)) {
        event.preventDefault()
        if (!window.matchMedia("(min-width: 48rem)").matches) return
        if (sidebar.hidden) sidebar.set(false)
        fullList.toggle()
        return
      }
      // The "Needs you" filter (issue 07): ⌘⌥A turns it on and off, and Esc
      // clears it when no layer, field or full list takes the Esc. A card
      // that takes Esc (the question card skips) takes it in the capture
      // phase and prevents it, so the check at the top ends this one: one
      // Esc does one thing.
      if (matchesChord(event, needsYouChord)) {
        event.preventDefault()
        setNeedsOnly((on) => !on)
        return
      }
      if (
        event.key === "Escape" &&
        needsOnly &&
        !fullList.full &&
        !isTextTarget(event.target) &&
        document.querySelector(openLayer) === null
      ) {
        event.preventDefault()
        setNeedsOnly(false)
        return
      }
      // The one-key N is for the browser, where ⌘N opens a window. The
      // shell has ⌘N (the key table).
      if (!shell && shortcutKey(event) === keyRow("new-thread-key").chord.key) {
        event.preventDefault()
        newThread()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [navigate, open.agent, sidebar, startDialog.open, fullList, needsOnly])

  // The sheet is for a narrow window. It closes when the window gets wide.
  React.useEffect(() => {
    const wide = window.matchMedia(WIDE_QUERY)
    const onChange = () => {
      if (wide.matches) setSheetOpen(false)
      else shrinkFullList()
    }
    wide.addEventListener("change", onChange)
    return () => wide.removeEventListener("change", onChange)
  }, [shrinkFullList])

  const openMenu = () => setMenuOpen(true)
  const setSidebarHidden = sidebar.set
  const paletteActions = React.useMemo<PaletteActions>(
    () => ({
      "needs-you": () => {
        setNeedsOnly(true)
        // The filter shows in the sidebar, or in the sheet on a narrow window.
        if (window.matchMedia(WIDE_QUERY).matches) {
          setSidebarHidden(false)
        } else setSheetOpen(true)
        // The row of the filter takes the focus, so it does not stay behind
        // the sheet.
        return () => visibleNeedsYouRow()
      },
    }),
    [setSidebarHidden],
  )
  // The runner states (desktop shell spec 5.5). The browser build shows none.
  const runnerSlots = useRunnerSlots()
  const sidebarProps = {
    needsOnly,
    onNeedsOnly: setNeedsOnly,
    selectedThread: open.thread,
    agent: open.agent,
    workspace,
    workspaceActive: workspaceOf(pathname) !== null,
    onSearch: openMenu,
    // The runner states (spec 5.5) and the update row of the app (spec
    // 5.21).
    slots: { ...runnerSlots, foot: <UpdateRow /> },
  }
  return (
    <MarkHubContext.Provider value={hub}>
      <SidebarSheetContext.Provider value={openSheet}>
        <SidebarHiddenContext.Provider value={hiddenValue}>
          {/* The full list grows over the page from the left edge of this box. */}
          <div className="relative flex h-full min-w-0">
            <aside
              data-slot="sidebar-aside"
              className={cn(
                "hidden w-58 shrink-0 border-r",
                !sidebar.hidden && "md:flex",
              )}
            >
              <ThinSidebar
                {...sidebarProps}
                onHide={() => {
                  fullList.shrink()
                  sidebar.set(true)
                }}
                fullList={fullList}
                className="w-full"
              />
            </aside>
            {/* The full list covers the page: no focus, no click, no key. */}
            <div
              data-slot="main-column"
              inert={fullList.full}
              className="flex min-w-0 flex-1 flex-col"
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
                The threads by repository, and the Workspace.
              </SheetDescription>
              <ThinSidebar
                {...sidebarProps}
                onSearch={() => {
                  setSheetOpen(false)
                  openMenu()
                }}
                onNavigate={() => setSheetOpen(false)}
                className="h-full"
              />
            </SheetContent>
          </Sheet>
          <Palette
            open={menuOpen}
            onOpenChange={setMenuOpen}
            actions={paletteActions}
          />
          <StartDialog />
          <HandoffDialog />
        </SidebarHiddenContext.Provider>
      </SidebarSheetContext.Provider>
    </MarkHubContext.Provider>
  )
}

/** The live runs of the host, which also tell the host thread list to read again. */
function LiveRuns({ children }: { children: React.ReactNode }) {
  const refreshHost = useRefreshHostThreads()
  return (
    <LiveRunsProvider onThreadsChange={refreshHost}>
      {children}
    </LiveRunsProvider>
  )
}

/** The sidebar and the page. The phone approval route has no shell. */
export function Shell() {
  return (
    <div className="h-dvh text-sm">
      <Toaster>
        <StartDialogProvider>
          <HandoffDialogProvider>
            <ThreadListProvider>
              <LiveRuns>
                <ShellBody />
              </LiveRuns>
            </ThreadListProvider>
          </HandoffDialogProvider>
        </StartDialogProvider>
      </Toaster>
    </div>
  )
}
