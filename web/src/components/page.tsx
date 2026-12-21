import { useCanGoBack, useRouter } from "@tanstack/react-router"
import { ChevronLeftIcon, MenuIcon, PanelLeftIcon } from "lucide-react"
// The pieces that every screen shares: the header, the label of a section,
// the look of a row, and the message of a failed load.
import * as React from "react"

import { ApiRequestError } from "@/api/client"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useIsPhone } from "@/hooks/use-media-query"
import { keyAria, keyLabel, keyRow } from "@/lib/keys"
import { cn } from "@/lib/utils"

/**
 * Below 768 px the sidebar is a sheet. The shell gives this the function
 * that opens it, and each screen header shows the button for it.
 */
export const SidebarSheetContext = React.createContext<(() => void) | null>(
  null,
)

/**
 * The sidebar that the owner hid on a wide window (⌘B, desktop shell spec
 * 5.16), and the function that shows it again. Null in a shell with no
 * sidebar.
 */
export const SidebarHiddenContext = React.createContext<{
  hidden: boolean
  show: () => void
} | null>(null)

/**
 * Back on the phone: the screen before, as a push stack does (thread
 * screens issue 09). A screen that the owner opened first (a link, a
 * reload) has none, so back opens the home list.
 */
export function useBack(): () => void {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  return () => {
    if (canGoBack) router.history.back()
    // In place of the screen, so the back of the browser does not return to it.
    else void router.navigate({ to: "/", replace: true })
  }
}

/**
 * The button that opens the sidebar sheet. It shows only below 768 px. On a
 * wide window with the sidebar hidden, the button that shows it takes its
 * place, after the traffic lights in the desktop shell. On the phone, each
 * screen is above the home list, so back takes its place: the home list
 * opens the sheet from its more button.
 */
export function SidebarButton({ className }: { className?: string }) {
  const open = React.useContext(SidebarSheetContext)
  const sidebar = React.useContext(SidebarHiddenContext)
  const phone = useIsPhone()
  const back = useBack()
  return (
    <>
      {open !== null && phone && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Back"
          data-slot="phone-back"
          onClick={back}
          className={cn("-ml-1.5 shrink-0 md:hidden", className)}
        >
          <ChevronLeftIcon />
        </Button>
      )}
      {open !== null && !phone && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Open the menu"
                data-slot="sidebar-button"
                onClick={open}
                className={cn("-ml-1.5 shrink-0 md:hidden", className)}
              />
            }
          >
            <MenuIcon />
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start">
            Open the menu
          </TooltipContent>
        </Tooltip>
      )}
      {sidebar?.hidden === true && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Show the sidebar"
                aria-keyshortcuts={keyAria(keyRow("sidebar").chord)}
                data-slot="sidebar-show"
                onClick={sidebar.show}
                className={cn(
                  "-ml-1.5 hidden shrink-0 md:inline-flex",
                  className,
                )}
              />
            }
          >
            <PanelLeftIcon />
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start">
            Show the sidebar <Kbd>{keyLabel(keyRow("sidebar").chord)}</Kbd>
          </TooltipContent>
        </Tooltip>
      )}
    </>
  )
}

export function SectionLabel({
  children,
  count,
  className,
}: {
  children: React.ReactNode
  count?: number
  className?: string
}) {
  return (
    <h4
      className={cn(
        "flex items-center gap-2 text-xs leading-5 font-medium text-muted-foreground",
        className,
      )}
    >
      {children}
      {count !== undefined && (
        <span className="text-muted-foreground num">{count}</span>
      )}
    </h4>
  )
}

export function Mono({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <span
      className={cn(
        "font-mono text-[0.8125rem] font-medium text-foreground",
        className,
      )}
    >
      {children}
    </span>
  )
}

export const rowFocus =
  "outline-none hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"

export function PageHeader({
  title,
  sub,
  toolbar,
  thread = false,
  children,
}: {
  title: React.ReactNode
  sub?: React.ReactNode
  /** Controls right after the title, as wide as the rest of the header. */
  toolbar?: React.ReactNode
  /**
   * The 52px header of the thread screens (round 12 of the mocks), so the
   * New thread page and the thread view line up. Else 56px.
   */
  thread?: boolean
  children?: React.ReactNode
}) {
  return (
    <header
      className={cn(
        "flex shrink-0 items-center gap-3 border-b px-6",
        thread ? "min-h-13" : "min-h-14",
      )}
    >
      <SidebarButton />
      <div className="flex min-w-0 items-baseline gap-3">
        <h3 className="shrink-0 text-[0.9375rem] font-medium tracking-[-0.005em]">
          {title}
        </h3>
        {sub && (
          <span className="truncate text-[0.8125rem] text-muted-foreground num">
            {sub}
          </span>
        )}
      </div>
      {toolbar}
      {children && (
        <div className="ml-auto flex items-center gap-2">{children}</div>
      )}
    </header>
  )
}

/** The message of a screen whose data did not load. */
export function ScreenError({
  error,
  what,
  missing,
}: {
  error: unknown
  what: string
  /** The message for a 404. */
  missing: string
}) {
  const notFound =
    error instanceof ApiRequestError && error.code === "not_found"
  const message = error instanceof Error ? error.message : ""
  return (
    <p role="alert" className="px-6 py-5 text-[0.8125rem] text-destructive">
      {notFound ? missing : `The service did not give ${what}. ${message}`}
    </p>
  )
}
