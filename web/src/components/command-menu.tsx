import { useNavigate } from "@tanstack/react-router"
import { BotIcon, PlusIcon, type LucideIcon } from "lucide-react"
import * as React from "react"

import { newestRuns } from "@/api/home-view"
import { useAgents, useRecentRuns } from "@/api/queries"
import { startableAgents, type Run } from "@/api/view"
import { useStartDialog } from "@/app/start-dialog-state"
import { newThreadPage, screens, settingsScreen } from "@/components/nav"
import { StatusIcon } from "@/components/run/status"
import {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"

type Item = {
  /** A stable key. */
  value: string
  /** The text that the search field filters on. */
  text: string
  act: () => void
} & (
  | { kind: "start"; agentId: string }
  | { kind: "screen"; label: string; icon: LucideIcon }
  | { kind: "agent"; agentId: string }
  | { kind: "run"; run: Run }
)

type Group = { value: string; items: Item[] }

const RECENT_COUNT = 3

const groupLabel =
  "px-2 py-1.5 text-xs leading-4 font-medium text-muted-foreground"
const itemRow =
  "group/item h-8 gap-2 rounded-md px-2 py-0 text-[0.8125rem] sm:min-h-8 sm:text-[0.8125rem] [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"

function ItemBody({ item }: { item: Item }) {
  if (item.kind === "start") {
    return (
      <>
        <PlusIcon />
        <span className="min-w-0 truncate">
          Start a run of{" "}
          <span className="font-mono text-xs font-medium">{item.agentId}</span>…
        </span>
      </>
    )
  }
  if (item.kind === "screen") {
    return (
      <>
        <item.icon />
        {item.label}
      </>
    )
  }
  if (item.kind === "agent") {
    return (
      <>
        <BotIcon />
        <span className="min-w-0 truncate font-mono text-xs font-medium">
          {item.agentId}
        </span>
      </>
    )
  }
  const { run } = item
  return (
    <>
      <StatusIcon status={run.status} />
      <span className="min-w-0 truncate">
        <span className="font-mono text-xs font-medium">{run.agent}</span>{" "}
        <span className="text-muted-foreground num">#{run.n}</span>{" "}
        {run.summary}
      </span>
      <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground num group-data-highlighted/item:hidden">
        {run.started}
      </span>
    </>
  )
}

function MenuBody({
  close,
  onOpenDialog,
}: {
  close: () => void
  /** The item that runs opens another dialog, which takes the focus. */
  onOpenDialog: () => void
}) {
  const navigate = useNavigate()
  const { openFor } = useStartDialog()
  const agents = useAgents().data
  const ids = React.useMemo(
    () =>
      (agents ?? []).filter((a) => a.kind === "agent").map((agent) => agent.id),
    [agents],
  )
  const recent = useRecentRuns(ids)
  const recentPending = agents === undefined || recent.pending
  const [query, setQuery] = React.useState("")
  // The start times of the runs are words that count from the open.
  const [openedAt] = React.useState(() => Date.now())

  const groups = React.useMemo<Group[]>(() => {
    const list = agents ?? []
    const start: Item[] = startableAgents(list).map((a) => ({
      kind: "start",
      value: `start:${a.id}`,
      text: `Start a run of ${a.id}`,
      agentId: a.id,
      act: () => openFor(a.id),
    }))
    const go: Item[] = [
      ...[newThreadPage, ...screens, settingsScreen].map((screen): Item => ({
        kind: "screen",
        value: `go:${screen.id}`,
        text: screen.label,
        label: screen.label,
        icon: screen.icon,
        act: () => void navigate({ to: screen.to }),
      })),
      ...list.map((a): Item => ({
        kind: "agent",
        value: `agent:${a.id}`,
        text: a.id,
        agentId: a.id,
        act: () =>
          void navigate({ to: "/agents/$agentId", params: { agentId: a.id } }),
      })),
    ]
    const runs: Item[] = recentPending
      ? []
      : newestRuns(recent.runs, RECENT_COUNT, "all", openedAt).map(
          (run): Item => ({
            kind: "run",
            value: `run:${run.id}`,
            // The title is the thread title for a first run, so a search
            // for the name that the owner gave finds it.
            text: `${run.agent} #${run.n} ${run.title} ${run.summary}`,
            run,
            act: () =>
              void navigate({ to: "/runs/$runId", params: { runId: run.id } }),
          }),
        )
    return [
      { value: "Start a run", items: start },
      { value: "Go to", items: go },
      { value: "Recent runs", items: runs },
    ].filter((group) => group.items.length > 0)
  }, [agents, recent.runs, recentPending, openedAt, navigate, openFor])

  const run = (item: Item) => {
    if (item.kind === "start") onOpenDialog()
    close()
    item.act()
  }
  return (
    <Command
      items={groups}
      itemToStringValue={(item) => (item as Item).text}
      value={query}
      onValueChange={(value) => setQuery(value)}
    >
      <CommandInput
        aria-label="Search"
        placeholder="Type a command or search…"
        endAddon={<Kbd>Esc</Kbd>}
      />
      <CommandEmpty className="text-[0.8125rem] not-empty:px-3 not-empty:py-6 sm:text-[0.8125rem]">
        Nothing matches.
      </CommandEmpty>
      <CommandList className="not-empty:p-0 in-data-has-overflow-y:pe-0">
        {(group: Group) => (
          <CommandGroup
            key={group.value}
            items={group.items}
            data-group={group.value}
            className="p-1 [[role=group]+&]:mt-0 [[role=group]+&]:border-t"
          >
            <CommandGroupLabel className={groupLabel}>
              {group.value}
            </CommandGroupLabel>
            <CommandCollection>
              {(item: Item) => (
                <CommandItem
                  key={item.value}
                  value={item}
                  data-item={item.value}
                  className={itemRow}
                  onClick={() => run(item)}
                >
                  <ItemBody item={item} />
                  <Kbd
                    aria-hidden
                    className="ml-auto hidden group-data-highlighted/item:inline-flex"
                  >
                    ↵
                  </Kbd>
                </CommandItem>
              )}
            </CommandCollection>
          </CommandGroup>
        )}
      </CommandList>
      {recentPending && query === "" && (
        // The runs come a moment after the menu. The rows hold their place.
        <div aria-hidden className="border-t p-1">
          <div className={groupLabel}>Recent runs</div>
          {["w-56", "w-64", "w-48"].map((width) => (
            <div key={width} className="flex h-8 items-center gap-2 px-2">
              <Skeleton className="size-4 rounded-full" />
              <Skeleton className={`h-3 ${width}`} />
              <Skeleton className="ml-auto h-3 w-9" />
            </div>
          ))}
        </div>
      )}
    </Command>
  )
}

/** The ⌘K menu: start a run, go to a screen or an agent, open a recent run. */
export function CommandMenu({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  // Nothing in the page is the trigger of this menu, so the menu keeps the
  // element that had the focus, and gives the focus back when it closes.
  const from = React.useRef<HTMLElement | null>(null)
  // An item that opens another dialog hands the focus to it. The menu then
  // gives nothing back, so it cannot take the focus from the new dialog.
  const handedOff = React.useRef(false)
  React.useLayoutEffect(() => {
    if (open && document.activeElement instanceof HTMLElement) {
      from.current = document.activeElement
      handedOff.current = false
    }
  }, [open])
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandDialogPopup
        finalFocus={() =>
          handedOff.current
            ? false
            : from.current?.isConnected && from.current !== document.body
              ? from.current
              : true
        }
        aria-label="Command menu"
        data-slot="command-menu"
        className="max-h-[min(44rem,100%)] max-w-110 overflow-hidden rounded-[0.875rem] shadow-xl before:hidden **:data-[slot=scroll-area-viewport]:data-has-overflow-y:pe-0"
      >
        <MenuBody
          close={() => onOpenChange(false)}
          onOpenDialog={() => (handedOff.current = true)}
        />
      </CommandDialogPopup>
    </CommandDialog>
  )
}
