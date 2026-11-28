// The Runs screen (spec 7): the feed of all agents, with an agent column and
// two menus that cut it by agent and by trigger. The feed itself is the one
// of the agent page.
import * as React from "react"
import { ChevronDownIcon } from "lucide-react"
import type { ApiFeedFilter } from "@platform/http/api-types"

import { cn } from "@/lib/utils"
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

const triggers = [
  { value: "schedule", label: "Schedule" },
  { value: "webhook", label: "Webhook" },
  { value: "manual", label: "Manual" },
  { value: "retry", label: "Retry" },
] as const

/** A menu in the row of the counts, with the look of a count. */
function CutMenu({
  name,
  value,
  label,
  options,
  onValue,
}: {
  name: string
  value: string
  label: string
  options: readonly { value: string; label: string }[]
  onValue: (value: string) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-cut={name.toLowerCase()}
        className={cn(
          "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap text-muted-foreground transition-colors outline-none hover:bg-muted/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:bg-muted/60",
          value !== "" && "border-foreground/40 bg-selected text-foreground"
        )}
      >
        {name}
        <span className="font-medium text-foreground">{label}</span>
        <ChevronDownIcon aria-hidden className="size-3.5" />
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
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function RunsScreen() {
  const { data: agents } = useSuspenseAgents()
  const [cut, setCut] = React.useState<AllFeedCut>({ agent: "", trigger: "" })
  // A change of the cut keeps the old feed, dimmed, until the new one is in.
  const shown = React.useDeferredValue(cut)
  const useFeed = (filter: ApiFeedFilter) => useSuspenseAllFeed(filter, shown)
  const agentOptions = agents
    .filter((agent) => agent.kind !== "placeholder")
    .map((agent) => ({ value: agent.id, label: agent.id }))
  return (
    <div data-screen="runs" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Runs" sub="All agents" />
      <div className="min-h-0 flex-1 px-6 pt-4 pb-5">
        <FeedPanel
          useFeed={useFeed}
          agentColumn
          pending={cut !== shown}
          empty="No run matches."
          controls={
            <>
              <CutMenu
                name="Agent"
                value={cut.agent}
                label={cut.agent || "all"}
                options={agentOptions}
                onValue={(agent) => setCut({ ...cut, agent })}
              />
              <CutMenu
                name="Trigger"
                value={cut.trigger}
                label={
                  triggers.find((t) => t.value === cut.trigger)?.label ?? "all"
                }
                options={triggers}
                onValue={(trigger) => setCut({ ...cut, trigger })}
              />
            </>
          }
        />
      </div>
    </div>
  )
}
