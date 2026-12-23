// The thin sidebar (desktop shell spec 5.7): the top row, the search row,
// the "Needs you" row, the threads grouped by repository, and the
// Workspace foot. It reads the shared thread list (`@/app/thread-list`).
//
// The slots: later tasks fill them and change nothing else here.
// - `banner`: a line or a banner under the search row, over the list (the
//   runner states, spec 5.5).
// - `rowActions`: the actions at the right of a row (the row menu, 5.17).
// - `foot`: rows over the Workspace row (the update row, 5.21).
// - `workspaceMeta`: the meta at the right of the Workspace row (the
//   quota, 5.12).
// - `muted`: a row keeps its last state with a muted mark (the runner
//   states, 5.5).
// - `quiet`: the banner says why the list is empty, so "No threads yet."
//   does not show (5.5).
import {
  foldedAncestor,
  modelLabel,
  providerLabelOf,
  needsYouGroups,
  type OwnerLabel,
  repositoryLabel,
  thinStatusOf,
  threadTree,
  titleOf,
  treeRowIds,
  type ListThread,
  type ThreadGroup,
  type ThreadListSnapshot,
  type TreeNode,
} from "@jrnxf/agents/chat/client"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  ChevronDownIcon,
  GitForkIcon,
  InboxIcon,
  LaptopIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelLeftIcon,
  SearchIcon,
  ServerIcon,
  Settings2Icon,
  SquarePenIcon,
} from "lucide-react"
import * as React from "react"

import { useReportInView, useThreadListSnapshot } from "@/app/thread-list"
import { Lockup } from "@/components/brand"
import {
  BandLead,
  bandsOpenMs,
  BandSide,
  CountLine,
  KeyHint,
  OwnerButtons,
  useFullListKeys,
  useRowBand,
  useRowCommands,
  type FullList,
} from "@/components/full-list"
import {
  newThreadPage,
  newThreadTo,
  type WorkspacePath,
} from "@/components/nav"
import { RepoMark } from "@/components/repo-mark"
import { useRowActions } from "@/components/row-menu"
import { ShownText } from "@/components/shown-text"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { reducedMotion, useIsPhone } from "@/hooks/use-media-query"
import { useClock } from "@/lib/clock"
import { keyAria, keyLabel, keyRow } from "@/lib/keys"
import { cn } from "@/lib/utils"

export type SidebarSlots = {
  banner?: React.ReactNode
  rowActions?: (thread: ListThread) => React.ReactNode
  foot?: React.ReactNode
  workspaceMeta?: React.ReactNode
  muted?: (thread: ListThread) => boolean
  quiet?: boolean
}

/** The key of the folded groups of this device. */
const FOLDS_KEY = "agents:sidebar-folds"

/**
 * The key of the folded parents of this device (thread tools spec 5.7). A
 * parent is open by default, so the list holds the folded ones.
 */
const CHILD_FOLDS_KEY = "agents:sidebar-child-folds"

/** The most folded parents the device keeps: the oldest fold goes first. */
const CHILD_FOLDS_MAX = 200

function readFolds(key: string): ReadonlySet<string> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
    return new Set(
      Array.isArray(kept)
        ? kept.filter((key): key is string => typeof key === "string")
        : [],
    )
  } catch {
    return new Set()
  }
}

/**
 * The folds kept on this device under `storageKey`: the folded groups (spec
 * 5.7, issue 05 item 6) or the folded parents (thread tools issue 09).
 */
function useFolds(storageKey: string, max = Number.POSITIVE_INFINITY) {
  const [folds, setFolds] = React.useState(() => readFolds(storageKey))
  const toggle = React.useCallback(
    (key: string) => {
      setFolds((before) => {
        const next = new Set(before)
        if (!next.delete(key)) next.add(key)
        try {
          localStorage.setItem(
            storageKey,
            JSON.stringify([...next].slice(-max)),
          )
        } catch {
          // No storage: the fold lasts until a reload.
        }
        return next
      })
    },
    [storageKey, max],
  )
  return { folds, toggle }
}

/**
 * The provider and the model, whole: "claude · Opus 5.5". It is the hover
 * title of a row. A host summary can name no model, and then the row text
 * is already the provider alone, so the row has no title.
 */
function engineOf(thread: ListThread): string | undefined {
  const { provider, model } = thread.summary
  return model === ""
    ? undefined
    : `${providerLabelOf(provider)} · ${engineText(thread)}`
}

/**
 * The text of a row at 232px: the model label alone, because the status
 * takes room and the provider would cut the model ("claude · O…"). The
 * provider shows only when the summary names no model.
 */
function engineText(thread: ListThread): string {
  const { provider, model } = thread.summary
  return model === "" ? providerLabelOf(provider) : modelLabel(model)
}

/** The color of the status of a row, by `status.state`: waiting reads in the attention color. */
const statusTone: Record<string, string> = {
  running: "text-live",
  waiting: "text-attn",
  failed: "text-muted-foreground",
  idle: "text-muted-foreground",
}

/** The state of a row at its end: live with its ring and age, or failed. */
export function RowStatus({
  thread,
  snapshot,
}: {
  thread: ListThread
  snapshot: ThreadListSnapshot
}) {
  const now = useClock()
  const status = thinStatusOf(
    thread.summary,
    snapshot.openCards.get(thread.summary.id) ?? null,
    now,
  )
  if (status === null) return null
  return (
    <span
      data-slot="row-status"
      data-state={status.state}
      className={cn(
        "ml-auto flex shrink-0 items-center gap-1 meta-size num",
        statusTone[status.state],
      )}
    >
      {status.ring && (
        <span
          aria-hidden
          className="size-2.5 shrink-0 animate-spin-slow status-ring motion-reduce:animate-none"
        />
      )}
      {status.text}
    </span>
  )
}

/** The text of part 3 in a thin row of the filter: what the owner does. */
function OwnerLine({ owner }: { owner: OwnerLabel }) {
  return (
    <span
      data-slot="owner-line"
      data-who={owner.who}
      data-case={owner.case}
      title={owner.text}
      className="truncate text-xs leading-4 text-soft-foreground"
    >
      <ShownText
        text={owner.text}
        parts={owner.textParts}
        interactive={false}
      />
    </span>
  )
}

/** The buttons of part 3 in a thin row of the filter, under its link. */
function ThinOwnerActions({
  thread,
  owner,
  onOpen,
}: {
  thread: ListThread
  owner: OwnerLabel
  onOpen: () => void
}) {
  const commands = useRowCommands(thread, owner, onOpen)
  if (commands.actions.length === 0 && commands.sent === null) return null
  return (
    <div
      data-slot="thin-owner"
      className="col-start-1 row-start-2 flex min-w-0 flex-col items-start gap-1 px-2 pb-1.5"
    >
      <OwnerButtons commands={commands} />
    </div>
  )
}

/** "2 child threads". */
function kidsLabel(kids: number): string {
  return `${kids} child ${kids === 1 ? "thread" : "threads"}`
}

/** The child count of a row: a chip at the start of its title line. */
const kidsChip =
  "inline-flex h-4 shrink-0 items-center gap-0.75 rounded-xs bg-fg7 px-1 meta-size font-medium text-muted-foreground num"

function KidsCount({ kids }: { kids: number }) {
  return (
    <>
      <GitForkIcon aria-hidden data-slot="kids-icon" className="size-[11px]" />
      {kids}
    </>
  )
}

function ThinRow({
  thread,
  snapshot,
  selected,
  marked,
  banded,
  filtered,
  full,
  holds,
  kids,
  fold,
  actions,
  muted,
  onNavigate,
  onOpen,
}: {
  thread: ListThread
  snapshot: ThreadListSnapshot
  selected: boolean
  /** The keyboard mark of the full list is on this row. */
  marked: boolean
  /** The band of the full list is in the page (`FullList.mounted`). */
  banded: boolean
  /** The "Needs you" filter is on: a thin row shows its part 3. */
  filtered: boolean
  /** The list is wide, or grows (`FullList.full`). */
  full: boolean
  /** The open thread sits under this row, and the fold hides it. */
  holds: boolean
  /** The children that the fold opens: the ones in the tree under the row. */
  kids: number
  /**
   * The fold of the children under the row (thread tools spec 5.7). With
   * it, the child count is the button that opens and closes the fold.
   * Without it (the "Needs you" filter), the rows are flat and no count shows.
   */
  fold?: { open: boolean; controls: string; onToggle: () => void }
  actions: React.ReactNode
  muted: boolean
  onNavigate?: () => void
  /** Opens a thread from the full list: the list shrinks first. */
  onOpen: (id: string) => void
}) {
  const { summary } = thread
  const rowBand = useRowBand(thread, snapshot, banded || filtered)
  const band = banded ? rowBand : null
  // The filter of a thin list: the row shows part 3 under its two lines.
  const owner = !banded && filtered ? (rowBand?.owner ?? null) : null
  const PlaceIcon = thread.place === "mac" ? LaptopIcon : ServerIcon
  const place =
    thread.place === "mac" ? "Mac" : thread.place === "host" ? "Host" : "Remote"
  return (
    <div
      data-slot="thread-row"
      data-owned={owner !== null || undefined}
      className="group/row relative grid rounded-md data-owned:hover:bg-sidebar-accent/60 data-owned:has-data-selected:bg-sidebar-accent"
    >
      <Link
        to="/threads/$threadId"
        params={{ threadId: summary.id }}
        onClick={(event) => {
          // A plain click on a card opens the thread after the shrink. A
          // click with a modifier keeps its own meaning (a new window).
          const plain =
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey
          if (full && plain) {
            event.preventDefault()
            onOpen(summary.id)
            return
          }
          onNavigate?.()
        }}
        data-slot="thin-row"
        data-thread={summary.id}
        data-selected={selected || undefined}
        data-marked={marked || undefined}
        data-holds={holds || undefined}
        data-muted={muted || undefined}
        aria-current={selected ? "page" : undefined}
        title={muted ? "The last state the runner gave" : undefined}
        className={cn(
          "col-start-1 row-start-1 flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-muted:opacity-55",
          owner === null
            ? "group-hover/row:not-data-holds:not-data-selected:bg-sidebar-accent/60 data-holds:bg-sidebar-accent/40 data-selected:bg-sidebar-accent"
            : "pb-1",
        )}
      >
        <span className="flex h-4 min-w-0 items-center gap-2 text-xs leading-4">
          <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
            <span
              data-slot="row-place"
              className="inline-flex h-4 shrink-0 items-center gap-0.75 rounded-xs bg-fg7 pr-1.25 pl-1 chip-size font-medium"
            >
              <PlaceIcon aria-hidden className="size-[11px]" />
              {place}
            </span>
            <span
              data-slot="row-engine"
              title={engineOf(thread)}
              className="truncate font-mono meta-size"
            >
              {engineText(thread)}
            </span>
          </span>
          <RowStatus thread={thread} snapshot={snapshot} />
        </span>
        <span className="flex h-5 min-w-0 items-center gap-1.5">
          {kids > 0 && (
            // The room of the fold button, which sits over it: a button
            // cannot live inside a link.
            <span aria-hidden className={cn(kidsChip, "invisible")}>
              <KidsCount kids={kids} />
            </span>
          )}
          <span
            data-slot="row-title"
            className={cn(
              "truncate text-ui text-foreground",
              selected && "font-medium",
            )}
          >
            {titleOf(summary)}
          </span>
        </span>
        {owner !== null && <OwnerLine owner={owner} />}
        {band !== null && (
          <BandLead thread={thread} snapshot={snapshot} band={band} />
        )}
      </Link>
      {kids > 0 && fold !== undefined && (
        <button
          type="button"
          data-slot="row-kids"
          aria-expanded={fold.open}
          aria-controls={fold.open ? fold.controls : undefined}
          aria-label={kidsLabel(kids)}
          title={`${fold.open ? "Hide" : "Show"} ${kidsLabel(kids)}`}
          onClick={fold.onToggle}
          className={cn(
            kidsChip,
            "absolute top-[26px] left-2 outline-none group-has-data-muted/row:opacity-55 before:absolute before:-inset-1 hover:bg-fg10 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
          )}
        >
          <KidsCount kids={kids} />
        </button>
      )}
      {owner !== null && (
        <ThinOwnerActions
          thread={thread}
          owner={owner}
          onOpen={() => onOpen(summary.id)}
        />
      )}
      {band !== null && (
        <BandSide
          thread={thread}
          band={band}
          onOpen={() => onOpen(summary.id)}
        />
      )}
      {actions !== null && actions !== undefined && (
        <div
          data-slot="row-actions"
          className="absolute top-1 right-1 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-aria-expanded:opacity-100"
        >
          {actions}
        </div>
      )}
    </div>
  )
}

type RowFold = React.ComponentProps<typeof ThinRow>["fold"]

/**
 * A row and, under it, its children with the tree lines (thread tools spec
 * 5.7): one vertical line down the left edge of the children, at the center
 * of the fork icon of the parent, and an elbow to each child. The line ends
 * at the elbow of the last child. With `folds` null (the filter), the rows
 * have no fold.
 */
function TreeRows({
  node,
  folds,
  renderRow,
}: {
  node: TreeNode
  folds: { folds: ReadonlySet<string>; toggle: (key: string) => void } | null
  renderRow: (
    thread: ListThread,
    fold: RowFold,
    kids: number,
  ) => React.ReactNode
}) {
  const id = node.thread.summary.id
  const childrenId = `thread-children-${id}`
  const open = folds !== null && !folds.folds.has(id)
  const fold: RowFold =
    folds === null || node.children.length === 0
      ? undefined
      : { open, controls: childrenId, onToggle: () => folds.toggle(id) }
  return (
    <>
      {renderRow(node.thread, fold, node.children.length)}
      {open && node.children.length > 0 && (
        <div
          id={childrenId}
          role="group"
          aria-label={`Child threads of ${titleOf(node.thread.summary)}`}
          data-slot="thread-children"
          className="flex flex-col gap-0.5"
        >
          {node.children.map((child, index) => {
            const last = index === node.children.length - 1
            return (
              <div
                key={`${child.thread.source}:${child.thread.summary.id}`}
                data-slot="tree-child"
                className="relative flex flex-col gap-0.5 pl-7"
              >
                {/* The center of the fork icon: 8px of row, 4px of chip, half of 11px. */}
                <span
                  aria-hidden
                  data-slot="tree-line"
                  className={cn(
                    "absolute -top-0.5 left-[17px] w-px bg-border-strong",
                    last ? "h-[27px]" : "bottom-0",
                  )}
                />
                <span
                  aria-hidden
                  data-slot="tree-elbow"
                  className="absolute top-6 left-[17px] h-px w-[11px] bg-border-strong"
                />
                <TreeRows node={child} folds={folds} renderRow={renderRow} />
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}

function GroupHeader({
  group,
  folded,
  count,
  onToggle,
}: {
  group: ThreadGroup
  folded: boolean
  count: number
  onToggle: () => void
}) {
  const label = repositoryLabel(group.place) ?? "No folder"
  return (
    <button
      type="button"
      data-slot="group-header"
      aria-expanded={!folded}
      onClick={onToggle}
      className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {/* With no hub, the mark sends no request (MarkHubContext). */}
      <RepoMark label={label} repository={group.place.repository} />
      <span className="truncate">{label}</span>
      <span className="ml-auto meta-size font-normal num">{count}</span>
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "ml-0.5 size-3 shrink-0 transition-transform duration-120 ease-out motion-reduce:transition-none",
          folded && "-rotate-90",
        )}
      />
    </button>
  )
}

/** Rows in the shape of thin rows, while the list loads (issue 05 item 10). */
function SkeletonRows() {
  return (
    <div
      data-slot="sidebar-skeleton"
      aria-hidden
      className="flex flex-col gap-0.5"
    >
      <div className="flex h-7 items-center gap-1.5 px-2">
        <Skeleton shape="mark" className="size-4" />
        <Skeleton className="h-3 w-24" />
      </div>
      {[0, 1, 2, 3].map((n) => (
        <div key={n} className="flex flex-col gap-0.5 px-2 py-1.5">
          <div className="flex h-4 items-center gap-2">
            <Skeleton shape="chip" className="h-4 w-10" />
            <Skeleton className="h-3 w-20" />
            <Skeleton className="ml-auto h-3 w-6" />
          </div>
          <div className="flex h-5 items-center">
            <Skeleton className={cn("h-3.5", n % 2 === 0 ? "w-40" : "w-32")} />
          </div>
        </div>
      ))}
    </div>
  )
}

/** A sidebar icon button of the top row. */
const topButton =
  "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none [&_svg]:size-4"

/** A row of the nav: "Needs you", "Workspace", and the rows of the foot slot. */
export const navRow =
  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-ui text-foreground outline-none hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:bg-sidebar-accent data-active:bg-sidebar-accent [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"

export function ThinSidebar({
  selectedThread,
  agent,
  workspace,
  workspaceActive,
  needsOnly,
  onNeedsOnly,
  slots = {},
  onSearch,
  onHide,
  onNavigate,
  fullList,
  className,
}: {
  /** The id of the open thread, for the selected row. */
  selectedThread: string | undefined
  /** The agent of the open page, for the new thread form. */
  agent: string | undefined
  /** The Workspace screen that the Workspace row opens. */
  workspace: WorkspacePath
  /** A Workspace screen is open. */
  workspaceActive: boolean
  /** The "Needs you" filter is on. The shell holds it, so the palette sets it. */
  needsOnly: boolean
  onNeedsOnly: (on: boolean) => void
  slots?: SidebarSlots
  onSearch: () => void
  /** Hides the sidebar. The narrow sheet has none. */
  onHide?: () => void
  /** Runs after a click on a link: the sheet closes. */
  onNavigate?: () => void
  /**
   * The full list (spec 5.8): the sidebar of a wide window grows into it.
   * The narrow sheet has none.
   */
  fullList?: FullList
  className?: string
}) {
  // The phone opens the new thread above its home list (issue 09).
  const phone = useIsPhone()
  const snapshot = useThreadListSnapshot()
  const { folds, toggle } = useFolds(FOLDS_KEY)
  const childFolds = useFolds(CHILD_FOLDS_KEY, CHILD_FOLDS_MAX)
  // The filter shows the threads of the one count (spec 5.10).
  const groups = React.useMemo(
    () =>
      needsOnly
        ? needsYouGroups(snapshot.groups, snapshot.needsYou)
        : snapshot.groups,
    [needsOnly, snapshot.groups, snapshot.needsYou],
  )
  const needsCount = snapshot.needsYou.size
  const palette = keyRow("palette").chord
  const hide = keyRow("sidebar").chord
  const fullKey = keyRow("full-list").chord
  const navigate = useNavigate()
  const banded = fullList?.mounted ?? false
  const full = fullList?.full ?? false
  const shrink = fullList?.shrink

  // The keyboard mark of the full list starts on the open thread.
  const [mark, setMark] = React.useState<string | null>(null)
  const [markedFull, setMarkedFull] = React.useState(full)
  if (markedFull !== full) {
    setMarkedFull(full)
    if (full) setMark(selectedThread ?? null)
  }
  // The marked card stays in view. At the grow, the scroll waits for the
  // bands to open, because the cards below the first one move down.
  const navRef = React.useRef<HTMLElement>(null)
  const scrolledFull = React.useRef(false)
  React.useEffect(() => {
    if (!full) {
      scrolledFull.current = false
      return
    }
    if (mark === null) return
    const scroll = () =>
      navRef.current
        ?.querySelector(`[data-slot="thin-row"][data-thread="${mark}"]`)
        ?.scrollIntoView({ block: "nearest" })
    if (scrolledFull.current) {
      scroll()
      return
    }
    scrolledFull.current = true
    const nav = navRef.current
    if (nav === null || bandsOpenMs() === 0) {
      scroll()
      return
    }
    // The bands open on the next frame, so a timer of their time ends a
    // frame early. The end of their transition is the true end; the timer
    // is for a transition that does not run.
    const onEnd = (event: TransitionEvent) => {
      if (event.propertyName !== "grid-template-rows") return
      done()
    }
    const timer = setTimeout(() => done(), bandsOpenMs() + 100)
    const done = () => {
      clearTimeout(timer)
      nav.removeEventListener("transitionend", onEnd)
      scroll()
    }
    nav.addEventListener("transitionend", onEnd)
    return () => {
      clearTimeout(timer)
      nav.removeEventListener("transitionend", onEnd)
    }
  }, [full, mark])
  // Each group as a tree of parents and children (thread tools spec 5.7).
  // The filter is a flat list: each thread that needs the owner is its own
  // row, and no fold can hide one.
  const trees = React.useMemo(
    () =>
      new Map(
        groups.map((group) => [
          group.key,
          needsOnly
            ? group.threads.map((thread) => ({ thread, children: [] }))
            : threadTree(group.threads),
        ]),
      ),
    [groups, needsOnly],
  )
  const rowIds = React.useMemo(
    () =>
      groups
        .filter((group) => !folds.has(group.key))
        .flatMap((group) =>
          treeRowIds(trees.get(group.key) ?? [], childFolds.folds),
        ),
    [groups, folds, trees, childFolds.folds],
  )
  // A fold that hides the marked row moves the mark to the folded parent, so
  // the keys never act on a row that is not in view.
  const markHidden = React.useMemo(() => {
    if (mark === null || rowIds.includes(mark)) return null
    for (const group of groups) {
      if (folds.has(group.key)) continue
      const parent = foldedAncestor(
        trees.get(group.key) ?? [],
        childFolds.folds,
        mark,
      )
      if (parent !== null) return parent
    }
    return null
  }, [mark, rowIds, groups, folds, trees, childFolds.folds])
  if (markHidden !== null) setMark(markHidden)
  // The folded parent that holds the open thread gets a quiet mark.
  const holdsSelected = React.useMemo(() => {
    if (selectedThread === undefined) return null
    for (const group of groups) {
      if (folds.has(group.key)) continue
      const parent = foldedAncestor(
        trees.get(group.key) ?? [],
        childFolds.folds,
        selectedThread,
      )
      if (parent !== null) return parent
    }
    return null
  }, [selectedThread, groups, folds, trees, childFolds.folds])
  // The rows in view get their tail streams first (spec 5.10).
  useReportInView(navRef, snapshot.loaded ? rowIds : [])
  // A link of the sidebar shrinks the list, and its page opens under it.
  const onRowNavigate = React.useCallback(() => {
    shrink?.()
    onNavigate?.()
  }, [shrink, onNavigate])
  // A card first shrinks the list, then opens its thread (spec 5.8). With
  // reduced motion the shrink takes one frame, so the thread opens at once.
  const openRow = React.useCallback(
    (id: string) => {
      onNavigate?.()
      const go = () =>
        void navigate({ to: "/threads/$threadId", params: { threadId: id } })
      if (full && shrink !== undefined && !reducedMotion()) {
        shrink(go)
        return
      }
      shrink?.()
      go()
    },
    [full, navigate, onNavigate, shrink],
  )
  const close = React.useCallback(() => shrink?.(), [shrink])
  const rowActions = useRowActions()
  const snoozeRow = React.useCallback(
    (id: string) => {
      const thread = snapshot.all.find((row) => row.summary.id === id)
      if (thread !== undefined) void rowActions.snooze(thread)
    },
    [snapshot.all, rowActions],
  )
  useFullListKeys({
    snooze: snoozeRow,
    active: full,
    rows: rowIds,
    mark,
    setMark,
    open: openRow,
    shrink: close,
  })
  // The keys of the list go to the list: at the grow the focus moves to it
  // from the page, which turns inert. At the shrink `useFullList` gives it
  // back.
  React.useEffect(() => {
    if (full) navRef.current?.focus({ preventScroll: true })
  }, [full])

  return (
    <div
      data-slot="sidebar"
      data-grows={fullList === undefined ? undefined : ""}
      data-banded={banded || undefined}
      data-full={full || undefined}
      onTransitionEnd={(event) => {
        if (
          event.target === event.currentTarget &&
          event.propertyName === "width"
        ) {
          fullList?.settle()
        }
      }}
      className={cn(
        "flex min-h-0 flex-col bg-sidebar text-ui leading-5",
        className,
      )}
    >
      <div
        data-slot="sidebar-top"
        className="flex h-11 shrink-0 items-center pr-3 pl-4"
      >
        <Lockup />
        {banded && <CountLine snapshot={snapshot} />}
        {fullList !== undefined && (
          <button
            type="button"
            data-slot="full-list-toggle"
            onClick={fullList.toggle}
            aria-label={full ? "Back to the sidebar" : "Show the full list"}
            aria-expanded={full}
            aria-keyshortcuts={keyAria(fullKey)}
            title={
              full
                ? "Back to the sidebar (Esc)"
                : `Show the full list (${keyLabel(fullKey)})`
            }
            className={cn(topButton, "ml-auto")}
          >
            {full ? (
              <Minimize2Icon aria-hidden />
            ) : (
              <Maximize2Icon aria-hidden />
            )}
          </button>
        )}
        {onHide !== undefined && (
          <button
            type="button"
            onClick={onHide}
            aria-label="Hide the sidebar"
            aria-keyshortcuts={keyAria(hide)}
            title={`Hide the sidebar (${keyLabel(hide)})`}
            className={cn(topButton, fullList === undefined && "ml-auto")}
          >
            <PanelLeftIcon aria-hidden />
          </button>
        )}
      </div>
      <div className="flex h-8 shrink-0 items-center gap-1 px-2">
        <button
          type="button"
          data-slot="search-row"
          aria-keyshortcuts={keyAria(palette)}
          onClick={onSearch}
          className="flex h-8 w-45 shrink-0 items-center gap-2 rounded-md border bg-background pr-1.5 pl-2 text-left text-ui text-muted-foreground outline-none hover:text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <SearchIcon aria-hidden className="size-3.5 shrink-0" />
          Search
          <Kbd size="sm" className="ml-auto">
            {keyLabel(palette)}
          </Kbd>
        </button>
        <Link
          to={newThreadTo(phone)}
          search={agent === undefined ? {} : { agent }}
          state={{ startFocus: true }}
          onClick={onNavigate}
          data-slot="new-thread-row"
          aria-label={newThreadPage.label}
          aria-keyshortcuts={keyAria(keyRow("new-thread").chord)}
          title={`${newThreadPage.label} (${keyLabel(keyRow("new-thread").chord)})`}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4"
        >
          <SquarePenIcon aria-hidden />
        </Link>
        {banded && <KeyHint />}
      </div>
      {slots.banner}
      <nav
        ref={navRef}
        tabIndex={-1}
        aria-label="Threads"
        className="mt-3 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3 outline-none"
      >
        <button
          type="button"
          data-slot="needs-you-row"
          aria-pressed={needsOnly}
          aria-keyshortcuts={keyAria(keyRow("needs-you").chord)}
          title={`Show only the threads that need you (${keyLabel(keyRow("needs-you").chord)})`}
          onClick={() => onNeedsOnly(!needsOnly)}
          className={cn(navRow, "shrink-0")}
        >
          <InboxIcon aria-hidden />
          Needs you
          {needsCount > 0 && (
            <span
              data-slot="needs-you-count"
              className="ml-auto inline-flex h-5 items-center rounded-full bg-attn-soft px-1.75 meta-size font-semibold text-attn num"
            >
              {needsCount}
            </span>
          )}
        </button>
        {!snapshot.loaded ? (
          <SkeletonRows />
        ) : groups.length === 0 ? (
          slots.quiet !== true && (
            <p
              data-slot="sidebar-empty"
              className="px-2 py-1 text-xs text-muted-foreground"
            >
              {needsOnly ? "Nothing needs you." : "No threads yet."}
            </p>
          )
        ) : (
          groups.map((group) => {
            const folded = folds.has(group.key)
            return (
              <div
                key={group.key}
                data-slot="thread-group"
                data-group={group.key}
                className="flex shrink-0 flex-col gap-0.5"
              >
                <GroupHeader
                  group={group}
                  folded={folded}
                  count={group.count}
                  onToggle={() => toggle(group.key)}
                />
                {!folded &&
                  (trees.get(group.key) ?? []).map((node) => (
                    <TreeRows
                      key={`${node.thread.source}:${node.thread.summary.id}`}
                      node={node}
                      folds={needsOnly ? null : childFolds}
                      renderRow={(thread, fold, kids) => (
                        <ThinRow
                          thread={thread}
                          snapshot={snapshot}
                          selected={thread.summary.id === selectedThread}
                          marked={full && thread.summary.id === mark}
                          banded={banded}
                          filtered={needsOnly}
                          full={full}
                          holds={thread.summary.id === holdsSelected}
                          onOpen={openRow}
                          kids={kids}
                          fold={fold}
                          actions={slots.rowActions?.(thread)}
                          muted={slots.muted?.(thread) ?? false}
                          onNavigate={onRowNavigate}
                        />
                      )}
                    />
                  ))}
              </div>
            )
          })
        )}
      </nav>
      <div
        data-slot="sidebar-foot"
        className="flex shrink-0 flex-col gap-0.5 border-t p-2"
      >
        {slots.foot}
        <Link
          to={workspace}
          onClick={onNavigate}
          data-slot="workspace-row"
          data-active={workspaceActive || undefined}
          className={navRow}
        >
          <Settings2Icon aria-hidden />
          Workspace
          {slots.workspaceMeta !== undefined && (
            <span className="ml-auto flex items-center">
              {slots.workspaceMeta}
            </span>
          )}
        </Link>
      </div>
    </div>
  )
}
