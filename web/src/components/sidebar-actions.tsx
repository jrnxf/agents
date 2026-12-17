import { useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  CheckIcon,
  CircleHelpIcon,
  EllipsisIcon,
  GitPullRequestIcon,
  LinkIcon,
  PencilIcon,
  SparklesIcon,
  WrenchIcon,
} from "lucide-react"
import * as React from "react"

import {
  failedChains,
  runQuery,
  useDismissNeeds,
  useGenerateTitle,
  useRenameThread,
  useSnoozeThreads,
} from "@/api/queries"
import { snoozeChoices } from "@/api/sidebar-view"
import {
  offerOfRun,
  useOptionalHandoffDialog,
} from "@/app/handoff-dialog-state"
import { useMenuChange, type LeftMark } from "@/components/sidebar-card"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"

import type { ApiThread } from "@platform/http/api-types"

import type { ThreadItem } from "@/api/feed-view"

// The actions of a thread row (needs-you sidebar, issue 04). One list, which
// the ⋯ menu and the right-click menu both read, so they always hold the
// same items. Each item has a key that works only while its menu is open.

/** One item of the menus of a row. */
export type RowAction = {
  /** The one key of the item, upper case. */
  key: string
  label: string
  icon: React.ReactNode
  run: () => void
  /** A separator follows the item: the main action. */
  main?: boolean
}

/** What a row acts on: its lead thread and every thread of its stack. */
export type ActionTarget = {
  item: ThreadItem
  thread: ApiThread | undefined
  chains: string[]
  left: LeftMark | null
}

type PanelActions = {
  snooze: (chains: string[]) => void
  wake: (chains: string[]) => void
  dismiss: (chains: string[]) => void
  /** Runs after an action that opens a page, so the sheet can close. */
  onNavigate: (() => void) | undefined
  /** The thread whose row shows the rename field, if one does. */
  renaming: string | null
  startRename: (chain: string) => void
  stopRename: () => void
  rename: (chain: string, title: string) => void
  generate: (chain: string) => void
  /** The names that the owner saved, until the list reads them. */
  named: ReadonlyMap<string, string>
  /** The threads whose "Generate a new title" call works. */
  generating: ReadonlySet<string>
}

const PanelActionsContext = React.createContext<PanelActions | null>(null)

/**
 * The writes of the row actions, once for the panel. They live above the
 * menus, so a write ends well after its menu closes. Snooze and Dismiss
 * mark the rows at once, and `onLeave` keeps them in place until the
 * pointer leaves the list. A write that fails drops the mark.
 */
export function PanelActionsProvider({
  onLeave,
  onStay,
  onNavigate,
  children,
}: {
  onLeave: (chains: string[], mark: LeftMark) => void
  onStay: (chains: string[]) => void
  onNavigate: (() => void) | undefined
  children: React.ReactNode
}) {
  const { mutate: snoozeWrite } = useSnoozeThreads()
  const { mutate: settleWrite } = useDismissNeeds()
  const { mutate: renameWrite } = useRenameThread()
  const { mutate: generateWrite } = useGenerateTitle()
  const [renaming, setRenaming] = React.useState<string | null>(null)
  const [named, setNamed] = React.useState<ReadonlyMap<string, string>>(
    new Map(),
  )
  const [generating, setGenerating] = React.useState<ReadonlySet<string>>(
    new Set(),
  )
  const value = React.useMemo<PanelActions>(
    () => ({
      snooze: (chains) => {
        // "Until tomorrow", from the clock of the key press.
        const until = (
          snoozeChoices(new Date())[1]?.until ?? new Date()
        ).toISOString()
        onLeave(chains, { mark: "snoozed", until })
        snoozeWrite(
          { chains, until },
          {
            onError: (error) => {
              onStay(failedChains(error, chains))
              toast.add({ title: "The snooze did not save" })
            },
          },
        )
      },
      wake: (chains) => snoozeWrite({ chains, until: null }),
      dismiss: (chains) => {
        onLeave(chains, { mark: "dismissed" })
        settleWrite(chains, {
          onError: (error) => {
            onStay(failedChains(error, chains))
            toast.add({ title: "The dismiss did not save" })
          },
        })
      },
      onNavigate,
      renaming,
      startRename: setRenaming,
      stopRename: () => setRenaming(null),
      rename: (chain, title) => {
        // The row shows the name at once. The mark goes after the list
        // loads again, so the old title never flashes back.
        setNamed((map) => new Map(map).set(chain, title))
        renameWrite(
          { chain, title },
          {
            onError: () => toast.add({ title: "The name did not save" }),
            onSettled: () =>
              setNamed((map) => {
                const next = new Map(map)
                next.delete(chain)
                return next
              }),
          },
        )
      },
      generate: (chain) => {
        setGenerating((set) => new Set(set).add(chain))
        generateWrite(chain, {
          onError: (error) =>
            toast.add({
              title: "No new title",
              description: error.message,
            }),
          onSettled: () =>
            setGenerating((set) => {
              const next = new Set(set)
              next.delete(chain)
              return next
            }),
        })
      },
      named,
      generating,
    }),
    [
      onLeave,
      onStay,
      onNavigate,
      snoozeWrite,
      settleWrite,
      renameWrite,
      generateWrite,
      renaming,
      named,
      generating,
    ],
  )
  return (
    <PanelActionsContext.Provider value={value}>
      {children}
    </PanelActionsContext.Provider>
  )
}

function usePanelActions(): PanelActions {
  const actions = React.useContext(PanelActionsContext)
  if (actions === null) throw new Error("Row actions are outside the panel")
  return actions
}

/** "Dismiss", or "Dismiss all 3" for a stack. */
const forAll = (word: string, count: number, rest = "") =>
  `${word}${count > 1 ? ` all ${count}` : ""}${rest}`

/**
 * The items of a row, in order: the main action and a separator, Generate
 * a new title, Rename, Snooze, Copy link, Open pull request and Dismiss.
 */
function useRowActions(target: ActionTarget): RowAction[] {
  const { item, thread, chains, left } = target
  const panel = usePanelActions()
  const navigate = useNavigate()
  const client = useQueryClient()
  const dialog = useOptionalHandoffDialog()
  const count = chains.length
  const actions: RowAction[] = []
  // Only a Needs you row takes its need: a Snoozed row waits for its
  // snooze to end, and a Working row has no need to act on.
  const need = left === null && item.section === "needs-you" ? item.need : null

  if (need?.kind === "answer") {
    actions.push({
      key: "A",
      label: "Answer in the thread",
      icon: <CircleHelpIcon />,
      main: true,
      run: () => {
        void navigate({
          to: "/threads/$threadId",
          params: { threadId: item.key },
        })
        panel.onNavigate?.()
      },
    })
  }
  const offer = need?.kind === "offer" ? need.offer : null
  if (offer !== null && offer.label !== null && dialog !== null) {
    actions.push({
      key: "F",
      label: offer.label,
      icon: <WrenchIcon />,
      main: true,
      run: () => {
        // The offer is mostly of the newest run, which the row holds. Else
        // the run of the offer loads first.
        const newest = thread?.run
        const found =
          newest !== undefined && newest.id === offer.runId
            ? Promise.resolve(newest)
            : client
                .fetchQuery(runQuery(offer.runId))
                .then((detail) => detail.run)
        void found
          .then((run) => {
            const filled = offerOfRun(run)
            if (filled === null) {
              toast.add({ title: "The offer is no longer open" })
              return
            }
            panel.onNavigate?.()
            dialog.open(filled)
          })
          .catch(() => toast.add({ title: "The offer did not load" }))
      },
    })
  }
  actions.push(
    {
      key: "T",
      label: "Generate a new title",
      icon: <SparklesIcon />,
      run: () => panel.generate(item.key),
    },
    {
      key: "R",
      label: "Rename",
      icon: <PencilIcon />,
      run: () => panel.startRename(item.key),
    },
  )
  if (left === null && item.section === "needs-you") {
    actions.push({
      key: "S",
      label: forAll("Snooze", count, " until tomorrow"),
      icon: <AlarmClockIcon />,
      run: () => panel.snooze(chains),
    })
  }
  if (left === null && item.section === "snoozed") {
    actions.push({
      key: "W",
      label: "Wake now",
      icon: <AlarmClockOffIcon />,
      run: () => panel.wake(chains),
    })
  }
  actions.push({
    key: "C",
    label: "Copy link",
    icon: <LinkIcon />,
    run: () => {
      const url = new URL(
        `/threads/${encodeURIComponent(item.key)}`,
        window.location.origin,
      ).href
      navigator.clipboard.writeText(url).then(
        () => toast.add({ title: "Link copied" }),
        () => toast.add({ title: "The link did not copy" }),
      )
    },
  })
  const pull = item.pullRequest
  if (pull !== null) {
    actions.push({
      key: "P",
      label: "Open pull request",
      icon: <GitPullRequestIcon />,
      run: () => {
        window.open(pull.url, "_blank", "noopener,noreferrer")
      },
    })
  }
  // An answer has no dismiss: only an answer moves it (settle answers 409).
  if (left === null && need !== null && need.kind !== "answer") {
    actions.push({
      key: "D",
      label: forAll("Dismiss", count),
      icon: <CheckIcon />,
      run: () => panel.dismiss(chains),
    })
  }
  return actions
}

/**
 * The keys of an open menu. A plain letter runs its item, and any other
 * plain letter does nothing, so the one-key shortcuts of the app (N, G
 * then D) do not fire while a menu is open. A key with ⌘, Ctrl or Alt
 * passes. Arrows, Enter, Space and Escape stay with the menu.
 */
function onMenuKey(
  event: React.KeyboardEvent<HTMLDivElement> & {
    preventBaseUIHandler: () => void
  },
) {
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key.length !== 1 || event.key === " ") return
  event.preventDefault()
  // The typeahead of the menu would move the highlight first.
  event.preventBaseUIHandler()
  const key = event.key.toUpperCase()
  const item = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[data-key]"),
  ].find((element) => element.dataset.key === key)
  if (item !== undefined && !item.hasAttribute("data-disabled")) item.click()
}

/** The first item has the highlight when a menu opens. */
function useFirstHighlight() {
  return React.useCallback((popup: HTMLDivElement | null) => {
    if (popup === null) return
    requestAnimationFrame(() => {
      popup.querySelector<HTMLElement>("[role=menuitem]")?.focus()
    })
  }, [])
}

/** The items of a row's menu, with each key at the right. */
function RowActionItems({ target }: { target: ActionTarget }) {
  const actions = useRowActions(target)
  return actions.map((action) => (
    <React.Fragment key={action.key}>
      <DropdownMenuItem
        data-key={action.key}
        aria-keyshortcuts={action.key}
        onClick={action.run}
      >
        {action.icon}
        <span className="min-w-0 flex-1 truncate">{action.label}</span>
        <DropdownMenuShortcut className="ml-3">
          {action.key}
        </DropdownMenuShortcut>
      </DropdownMenuItem>
      {action.main && <DropdownMenuSeparator />}
    </React.Fragment>
  ))
}

const menuWidth = "w-auto min-w-56"

/**
 * The ⋯ button of a row. It shows on hover, focus, and always on touch. It
 * hides with opacity, not display: Tab moves focus from the link to it, and
 * for that moment no element of the row has focus.
 */
function RowMenuButton({ className }: { className?: string }) {
  return (
    <DropdownMenuTrigger
      render={
        <button
          type="button"
          data-slot="row-menu"
          aria-label="Thread actions"
          className={cn(
            "pointer-events-none absolute right-1.5 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-[:focus-visible]/row:pointer-events-auto group-has-[:focus-visible]/row:opacity-100 group-has-[[data-popup-open]]/row:opacity-100 group-data-popup-open/row:opacity-100 hover:bg-foreground/7 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:pointer-events-auto data-popup-open:bg-foreground/7 data-popup-open:text-foreground data-popup-open:opacity-100 [&_svg]:size-4 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
            className,
          )}
        />
      }
    >
      <EllipsisIcon />
    </DropdownMenuTrigger>
  )
}

/**
 * The hover, focus and open-menu background of a row that holds a link and
 * a menu button. The row is the group, so the button lights it too.
 */
export const rowShell =
  "group/row relative shrink-0 rounded-md hover:bg-sidebar-accent has-[:focus-visible]:bg-sidebar-accent has-[[data-popup-open]]:bg-sidebar-accent data-popup-open:bg-sidebar-accent data-[active=true]:bg-sidebar-accent"

/**
 * The end of a row that the menu button takes on hover. A touch screen has
 * no hover, so there the end makes room for the button.
 */
export const underMenu =
  "[@media(hover:hover)]:group-hover/row:invisible [@media(hover:hover)]:group-has-[:focus-visible]/row:invisible [@media(hover:hover)]:group-has-[[data-popup-open]]/row:invisible [@media(hover:hover)]:group-data-popup-open/row:invisible [@media(hover:none)]:mr-7"

/**
 * The title of a row. While a call writes the first title or a new one,
 * a skeleton line takes its place in the same line box, and the new title
 * then fades in. A name that the owner saved shows at once.
 */
export function RowTitle({
  item,
  className,
}: {
  item: ThreadItem
  className?: string
}) {
  const panel = usePanelActions()
  const named = panel.named.get(item.key)
  const title = named ?? item.title
  // A name that the owner just saved shows at once, over a skeleton too.
  const pending =
    named === undefined && (item.titlePending || panel.generating.has(item.key))
  // The title fades in only when it follows a skeleton.
  const [shown, setShown] = React.useState({ pending, fade: false })
  if (shown.pending !== pending) setShown({ pending, fade: !pending })
  if (pending) {
    return (
      <span
        data-slot="row-title"
        data-pending
        className={cn("flex min-w-0 items-center", className)}
      >
        <span className="sr-only">{title}</span>
        <Skeleton tone="row" className="h-3 w-3/5 max-w-40 min-w-16" />
      </span>
    )
  }
  return (
    <span
      data-slot="row-title"
      className={cn(
        "min-w-0 truncate",
        shown.fade &&
          "animate-in duration-300 fade-in-0 motion-reduce:animate-none",
        className,
      )}
    >
      {title}
    </span>
  )
}

// The limit of the title route. A longer name gets a 400.
const titleLimit = 60

/**
 * The rename field of a row, over its title line. A link cannot hold an
 * input, so the field sits on top of the link. Enter saves and Escape
 * cancels. A blur saves too, as a click away does in most apps. An empty
 * or unchanged name saves nothing.
 */
function RenameField({
  chain,
  title,
  inputRef,
  className,
}: {
  chain: string
  title: string
  inputRef: React.RefObject<HTMLInputElement | null>
  className: string
}) {
  const panel = usePanelActions()
  const [value, setValue] = React.useState(title)
  const done = React.useRef(false)
  const finish = (save: boolean) => {
    if (done.current) return
    done.current = true
    const name = value.replace(/\s+/g, " ").trim()
    if (save && name !== "" && name !== title) panel.rename(chain, name)
    panel.stopRename()
  }
  return (
    <input
      ref={inputRef}
      data-slot="rename-field"
      aria-label="Thread name"
      maxLength={titleLimit}
      spellCheck={false}
      autoComplete="off"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        // The one-key shortcuts of the app stay quiet while the owner types.
        event.stopPropagation()
        if (event.key !== "Enter" && event.key !== "Escape") return
        event.preventDefault()
        finish(event.key === "Enter")
        // The focus goes back to the link of the row, as a menu gives it
        // back to its trigger.
        event.currentTarget.parentElement
          ?.querySelector<HTMLElement>("a[href]")
          ?.focus()
      }}
      onContextMenu={(event) => event.stopPropagation()}
      className={cn(
        "absolute z-10 h-6 min-w-0 rounded-md border border-ring bg-sidebar px-0.75 text-ui font-normal text-sidebar-foreground ring-3 ring-ring/50 outline-none",
        className,
      )}
    />
  )
}

/**
 * A row with its two menus: the right-click menu on the whole row and the
 * ⋯ menu at its end. Both read one action list.
 */
export function RowFrame({
  target,
  menuClassName,
  renameClassName,
  className,
  children,
  ...data
}: {
  target: ActionTarget
  /** Where the ⋯ button sits in the row. */
  menuClassName: string
  /** Where the rename field sits: over the title line. */
  renameClassName: string
  className?: string
  children: React.ReactNode
} & Record<`data-${string}`, string | number | boolean | undefined>) {
  const onMenuChange = useMenuChange(target.item.key)
  const highlight = useFirstHighlight()
  const panel = usePanelActions()
  const renaming = panel.renaming === target.item.key
  const field = React.useRef<HTMLInputElement | null>(null)
  // A menu gives the focus back to its trigger when it closes. After
  // Rename, the focus goes to the field instead. The field cannot take it
  // earlier: while the menu closes, it keeps the focus inside itself.
  const finalFocus = React.useCallback(() => field.current ?? true, [])
  return (
    <ContextMenu onOpenChange={onMenuChange}>
      <ContextMenuTrigger
        {...data}
        render={<div className={cn(rowShell, className)} />}
      >
        {children}
        {renaming && (
          <RenameField
            chain={target.item.key}
            title={panel.named.get(target.item.key) ?? target.item.title}
            inputRef={field}
            className={renameClassName}
          />
        )}
        <DropdownMenu modal={false} onOpenChange={onMenuChange}>
          <RowMenuButton className={menuClassName} />
          <DropdownMenuContent
            ref={highlight}
            align="end"
            className={menuWidth}
            finalFocus={finalFocus}
            onKeyDown={onMenuKey}
          >
            <RowActionItems target={target} />
          </DropdownMenuContent>
        </DropdownMenu>
      </ContextMenuTrigger>
      <ContextMenuContent
        ref={highlight}
        className={menuWidth}
        finalFocus={finalFocus}
        onKeyDown={onMenuKey}
      >
        <RowActionItems target={target} />
      </ContextMenuContent>
    </ContextMenu>
  )
}
