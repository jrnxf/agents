// The palette (desktop shell spec 5.11, issue 08): ⌘K and the search row
// open it. Three groups, "Go to", then threads, then agents. The thread
// search runs in the shared core over the summaries the window holds, so a
// key press sends no request. ↑ and ↓ move, Enter opens, Esc closes.
import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete"
import { Dialog } from "@base-ui/react/dialog"
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { BotIcon } from "lucide-react"
import * as React from "react"

import { agentsQuery } from "@/api/queries"
import { useHasHub, useThreadListSnapshot } from "@/app/thread-list"
import {
  paletteGroups,
  type PaletteAction,
  type PaletteAgent,
  type PaletteGroup,
  type PaletteItem,
} from "@/components/palette-view"
import { RepoMark } from "@/components/repo-mark"
import { Command, CommandDialog } from "@/components/ui/command"
import { keyLabel, keyRow } from "@/lib/keys"

/** The handlers of the "Go to" items that are not a route. */
export type PaletteActions = Partial<Record<PaletteAction, () => void>>

const NO_AGENTS: readonly PaletteAgent[] = []

function ItemBody({ item }: { item: PaletteItem }) {
  let lead: React.ReactNode
  let label: string
  let hint = item.hint
  if (item.kind === "go") {
    lead = <item.goTo.icon aria-hidden />
    label = item.goTo.label
    if (hint === null && item.goTo.key !== undefined) {
      hint = keyLabel(keyRow(item.goTo.key).chord)
    }
  } else if (item.kind === "thread") {
    const place = item.hint ?? "No folder"
    lead = (
      <RepoMark
        label={place}
        repository={item.thread.summary.place.repository}
      />
    )
    label = item.title
  } else {
    lead = <BotIcon aria-hidden />
    label = item.agentId
  }
  return (
    <>
      {lead}
      <span data-slot="palette-label" className="min-w-0 truncate">
        {label}
      </span>
      {hint !== null && (
        <span className="ml-auto max-w-60 shrink-0 truncate text-xs text-muted-foreground">
          {hint}
        </span>
      )}
    </>
  )
}

function PaletteBody({
  actions,
  onPick,
}: {
  actions: PaletteActions
  /** Closes the palette, then does the item. */
  onPick: (item: PaletteItem) => void
}) {
  const snapshot = useThreadListSnapshot()
  const hub = useHasHub()
  // Only a hub has agents. With no hub, no request.
  const agents = useQuery({ ...agentsQuery, enabled: hub }).data
  const [query, setQuery] = React.useState("")
  const handled = React.useMemo(
    () =>
      new Set(
        (Object.keys(actions) as PaletteAction[]).filter(
          (action) => actions[action] !== undefined,
        ),
      ),
    [actions],
  )
  const groups = React.useMemo(
    () =>
      paletteGroups({
        query,
        threads: snapshot.threads,
        agents: hub ? (agents ?? NO_AGENTS) : NO_AGENTS,
        needsCount: snapshot.needsYou.size,
        actions: handled,
      }),
    [query, snapshot.threads, snapshot.needsYou, agents, hub, handled],
  )
  return (
    <Command
      items={groups}
      mode="none"
      itemToStringValue={(item) => (item as PaletteItem).value}
      value={query}
      onValueChange={(value) => setQuery(value)}
    >
      <AutocompletePrimitive.Input
        autoFocus
        aria-label="Search"
        placeholder="Go to a thread, an agent or a view"
        data-slot="palette-input"
        className="block h-12 w-full shrink-0 border-b bg-transparent px-4 text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      <AutocompletePrimitive.Empty className="px-4 text-ui text-muted-foreground not-empty:py-4">
        No match.
      </AutocompletePrimitive.Empty>
      <AutocompletePrimitive.List
        data-slot="palette-list"
        className="max-h-105 scroll-py-1.5 overflow-y-auto overscroll-contain not-empty:p-1.5"
      >
        {(group: PaletteGroup) => (
          <AutocompletePrimitive.Group
            key={group.value}
            items={group.items}
            data-group={group.value}
          >
            <AutocompletePrimitive.GroupLabel className="px-2.5 pt-2 pb-1 text-xs leading-4 font-semibold text-muted-foreground">
              {group.value}
            </AutocompletePrimitive.GroupLabel>
            <AutocompletePrimitive.Collection>
              {(item: PaletteItem) => (
                <AutocompletePrimitive.Item
                  key={item.value}
                  value={item}
                  data-item={item.value}
                  onClick={() => onPick(item)}
                  className="flex h-8.5 cursor-default items-center gap-2.5 rounded-(--r) px-2.5 text-ui text-foreground outline-none select-none data-highlighted:bg-muted [&>svg]:size-3.5 [&>svg]:shrink-0"
                >
                  <ItemBody item={item} />
                </AutocompletePrimitive.Item>
              )}
            </AutocompletePrimitive.Collection>
          </AutocompletePrimitive.Group>
        )}
      </AutocompletePrimitive.List>
    </Command>
  )
}

/** The ⌘K palette. */
export function Palette({
  open,
  onOpenChange,
  actions,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  actions: PaletteActions
}) {
  const navigate = useNavigate()
  // Nothing in the page is the trigger of the palette, so it keeps the
  // element that had the focus, and gives the focus back when it closes. An
  // item that moves the page gives nothing back: the new page takes it.
  const from = React.useRef<HTMLElement | null>(null)
  const picked = React.useRef(false)
  React.useLayoutEffect(() => {
    if (open && document.activeElement instanceof HTMLElement) {
      from.current = document.activeElement
      picked.current = false
    }
  }, [open])

  const pick = (item: PaletteItem) => {
    picked.current = true
    onOpenChange(false)
    if (item.kind === "thread") {
      void navigate({
        to: "/threads/$threadId",
        params: { threadId: item.thread.summary.id },
      })
    } else if (item.kind === "agent") {
      void navigate({
        to: "/agents/$agentId",
        params: { agentId: item.agentId },
      })
    } else if ("action" in item.goTo) {
      picked.current = false
      actions[item.goTo.action]?.()
    } else if (item.goTo.to === "/") {
      void navigate({ to: "/", state: { startFocus: true } })
    } else {
      void navigate({ to: item.goTo.to })
    }
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop
          data-slot="palette-backdrop"
          className="fixed inset-0 z-50 bg-black/30 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0"
        />
        <Dialog.Viewport className="fixed inset-0 z-50 flex flex-col items-center px-4 pt-27.5 pb-4">
          <Dialog.Popup
            aria-label="Palette"
            data-slot="palette"
            finalFocus={() =>
              picked.current
                ? false
                : from.current?.isConnected && from.current !== document.body
                  ? from.current
                  : true
            }
            className="flex max-h-full w-full max-w-140 min-w-0 flex-col overflow-hidden rounded-(--r-lg) border bg-card text-card-foreground shadow-(--float-shadow) transition duration-150 ease-out outline-none data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0 motion-reduce:transition-none"
          >
            <PaletteBody actions={actions} onPick={pick} />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </CommandDialog>
  )
}
