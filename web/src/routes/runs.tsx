import { ChevronDownIcon } from "lucide-react"
// The Runs screen (spec 7): the feed of all agents, with an agent column and
// two menus that cut it by agent and by trigger. The feed itself is the one
// of the agent page.
import * as React from "react"

import {
  useSuspenseAgents,
  useSuspenseAllFeed,
  type AllFeedCut,
} from "@/api/queries"
import { PageHeader } from "@/components/page"
import { FeedPanel } from "@/components/runs-feed"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

import type { ApiFeedFilter } from "@platform/http/api-types"

const triggers = [
  { value: "schedule", label: "Schedule" },
  { value: "webhook", label: "Webhook" },
  { value: "manual", label: "Manual" },
  { value: "retry", label: "Retry" },
  { value: "ticket", label: "Ticket" },
  { value: "followup", label: "Follow-up" },
] as const

/** A menu in the row of the counts, with the look of a count. */
function CutMenu({
  name,
  value,
  label,
  options,
  onValue,
  mono = false,
}: {
  name: string
  value: string
  label: string
  options: readonly { value: string; label: string }[]
  /** With no handler the menu only shows, as in a skeleton. */
  onValue?: (value: string) => void
  /** The options are ids, so they show in the mono font. */
  mono?: boolean
}) {
  const id = mono && "font-mono"
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-cut={name.toLowerCase()}
        disabled={onValue === undefined}
        className={cn(
          "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap text-muted-foreground outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none data-popup-open:bg-muted/60 data-popup-open:text-foreground",
          value !== "" && "border-foreground/40 bg-selected text-foreground",
        )}
      >
        {name}
        <span className={cn("font-medium text-foreground", value !== "" && id)}>
          {label}
        </span>
        <ChevronDownIcon aria-hidden className="-mr-0.5 size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-40">
        <DropdownMenuRadioGroup value={value} onValueChange={onValue}>
          <DropdownMenuRadioItem value="" closeOnClick>
            All
          </DropdownMenuRadioItem>
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              closeOnClick
              className={cn(id)}
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The two menus that cut the feed. With no handler they only show, with no
 * cut, as the skeleton of the screen needs them.
 */
export function RunsCuts({
  cut = { agent: "", trigger: "" },
  agents = [],
  onCut,
}: {
  cut?: AllFeedCut
  agents?: string[]
  onCut?: (cut: AllFeedCut) => void
}) {
  return (
    <>
      <CutMenu
        name="Agent"
        mono
        value={cut.agent}
        label={cut.agent || "all"}
        options={agents.map((id) => ({ value: id, label: id }))}
        onValue={onCut && ((agent) => onCut({ ...cut, agent }))}
      />
      <CutMenu
        name="Trigger"
        value={cut.trigger}
        label={triggers.find((t) => t.value === cut.trigger)?.label ?? "all"}
        options={triggers}
        onValue={onCut && ((trigger) => onCut({ ...cut, trigger }))}
      />
    </>
  )
}

export function RunsScreen() {
  const { data: agents } = useSuspenseAgents()
  const [cut, setCut] = React.useState<AllFeedCut>({ agent: "", trigger: "" })
  // A change of the cut keeps the old feed, dimmed, until the new one is in.
  const shown = React.useDeferredValue(cut)
  // oxlint-disable-next-line react/hooks -- FeedPanel calls it as a hook, on each render
  const useFeed = (filter: ApiFeedFilter) => useSuspenseAllFeed(filter, shown)
  // The message of a feed with no run at all, under the cut that it shows.
  const empty =
    shown.agent === "" && shown.trigger === ""
      ? "No run yet."
      : shown.trigger === ""
        ? "This agent has no run yet."
        : shown.agent === ""
          ? "No run has this trigger."
          : "This agent has no run with this trigger."
  return (
    <div data-screen="runs" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Runs" sub="All agents" />
      <div className="min-h-0 flex-1 px-6 pt-4 pb-5">
        <FeedPanel
          useFeed={useFeed}
          agentColumn
          pending={cut !== shown}
          empty={empty}
          controls={
            <RunsCuts
              cut={cut}
              agents={agents
                .filter((agent) => agent.kind !== "placeholder")
                .map((agent) => agent.id)}
              onCut={setCut}
            />
          }
        />
      </div>
    </div>
  )
}
