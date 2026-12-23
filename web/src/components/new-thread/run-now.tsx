// The chips under the new thread composer: the agents that start with no
// text, the one that ran last first. A chip starts a run at once. They fill
// one row at every width, and a "more" chip lists the rest, with a search.
// The row stays one row because the skeleton of the page draws one row: it
// cannot know the agent count before the agents load. Only a fixed height
// keeps the heading of the centered column still when the chips come.
import { ChevronDownIcon, PlayIcon } from "lucide-react"
import * as React from "react"

import { nextLabel } from "@/api/home-view"
import { Button } from "@/components/ui/button"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearch,
  ComboboxTrigger,
} from "@/components/ui/combobox"
import { Kbd } from "@/components/ui/kbd"
import { Spinner } from "@/components/ui/spinner"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type { StartAgent } from "@/api/new-thread-view"

/** The time of a next run on a chip: "18:00" today, else "Fri 07:00". */
function whenLabel(atMs: number, nowMs: number): string {
  return nextLabel(atMs, nowMs).replace(/^Today /, "")
}

export function RunNow({
  agents,
  next,
  pending,
  onRun,
  inert = false,
}: {
  agents: readonly StartAgent[]
  /** The next scheduled run of each agent that has one. */
  next: ReadonlyMap<string, number>
  /** The agent whose start is on its way. */
  pending: string | null
  onRun: (agent: StartAgent) => void
  /** A copy that only shows, as the one that fades out after a send. */
  inert?: boolean
}) {
  const now = useMinute()
  const row = React.useRef<HTMLDivElement>(null)
  // How many chips show. All of them first, then fewer until they and the
  // more chip fit in one row. It counts again when the width changes. The
  // row is w-full for this: with mx-auto alone it is only as wide as its
  // chips, so a new width of the column does not reach the observer.
  // A new width makes a new object, so the count starts again even when all
  // the chips showed before.
  const [fit, setFit] = React.useState({ shown: agents.length })
  // The count also starts again when the chips change after it: the agent
  // that ran last moves to the front, or a next run moves to another day
  // and its label grows. The reset happens in the render, so no frame shows
  // the old count with the new chips.
  const content = agents
    .map((agent) => {
      const at = next.get(agent.id)
      return at === undefined ? agent.id : `${agent.id} ${whenLabel(at, now)}`
    })
    .join("\n")
  const [fitFor, setFitFor] = React.useState(content)
  if (fitFor !== content) {
    setFitFor(content)
    setFit({ shown: agents.length })
  }
  const shown = fit.shown
  // The chips whose name the row cuts short, as on a phone at 200% zoom.
  // Each one gets its full name as a title.
  const [cut, setCut] = React.useState<ReadonlySet<string>>(new Set())
  React.useLayoutEffect(() => {
    const node = row.current
    if (node === null) return
    let known = -1
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0)
      if (next === known) return
      known = next
      setFit({ shown: agents.length })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [agents.length])
  React.useLayoutEffect(() => {
    const node = row.current
    if (node === null || fit.shown === 0) return
    // Only the buttons count: the chips and the more chip. The combobox also
    // puts a hidden input in the row, at the top 0, which is not a row.
    const tops = new Set(
      Array.from(
        node.querySelectorAll<HTMLButtonElement>(":scope > button"),
        (button) => button.offsetTop,
      ),
    )
    if (tops.size > 1) {
      setFit({ shown: fit.shown - 1 })
      return
    }
    const names = Array.from(
      node.querySelectorAll<HTMLElement>("[data-agent-name]"),
      (name) =>
        name.scrollWidth > name.clientWidth ? (name.textContent ?? "") : "",
    ).filter((name) => name !== "")
    setCut((was) =>
      names.length === was.size && names.every((name) => was.has(name))
        ? was
        : new Set(names),
    )
  }, [fit])

  if (agents.length === 0) return null
  const rest = agents.slice(shown)
  const chip = (agent: StartAgent) => {
    const at = next.get(agent.id)
    return (
      <Button
        key={agent.id}
        type="button"
        variant="outline"
        size="chip"
        data-slot="run-now-chip"
        className="max-w-full min-w-0 shrink"
        aria-label={`Run ${agent.id} now`}
        title={cut.has(agent.id) ? agent.id : undefined}
        disabled={pending !== null}
        onClick={() => onRun(agent)}
      >
        <span className="flex text-muted-foreground">
          {pending === agent.id ? (
            <Spinner className="size-2.5" />
          ) : (
            <PlayIcon aria-hidden className="size-2.5" />
          )}
        </span>
        <span data-agent-name className="truncate font-mono">
          {agent.id}
        </span>
        {at !== undefined && (
          <span className="text-muted-foreground num">
            {whenLabel(at, now)}
          </span>
        )}
      </Button>
    )
  }
  return (
    <div
      ref={row}
      data-slot="run-now"
      inert={inert}
      // One chip or none: the row does not wrap, so a long first name
      // truncates beside the more chip. With wrap, the more chip goes to a
      // second row when the first chip fills the row, and no chip fits.
      className={cn(
        "mx-auto flex w-full max-w-144 items-center justify-center gap-2",
        shown <= 1 ? "flex-nowrap" : "flex-wrap",
      )}
    >
      {agents.slice(0, shown).map(chip)}
      {rest.length > 0 && (
        <Combobox<StartAgent>
          items={rest}
          value={null}
          onValueChange={(agent) => {
            if (agent !== null) onRun(agent)
          }}
          itemToStringLabel={(agent) => agent.id}
          isItemEqualToValue={(a, b) => a.id === b.id}
          autoHighlight
        >
          <ComboboxTrigger
            aria-label={`${rest.length} more agents`}
            render={
              <Button
                type="button"
                variant="outline"
                size="chip"
                disabled={pending !== null}
              />
            }
          >
            {rest.length} more
            <ChevronDownIcon aria-hidden className="size-3.5 opacity-60" />
          </ComboboxTrigger>
          <ComboboxPopup
            side="bottom"
            align="end"
            sideOffset={8}
            className="w-80"
          >
            <ComboboxSearch
              placeholder="Search agents"
              aria-label="Search agents"
            />
            <ComboboxEmpty>No agent has this name.</ComboboxEmpty>
            <ComboboxList>
              {(agent: StartAgent) => {
                const at = next.get(agent.id)
                return (
                  <ComboboxItem key={agent.id} value={agent}>
                    <span className="font-mono text-xs">{agent.id}</span>
                    {at !== undefined && (
                      <span className="text-xs text-muted-foreground num">
                        next {whenLabel(at, now)}
                      </span>
                    )}
                    <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
                      <PlayIcon aria-hidden className="size-2.5" />
                      Run
                    </span>
                  </ComboboxItem>
                )
              }}
            </ComboboxList>
            <p className="border-t px-3 py-2 text-xs text-muted-foreground">
              Or type <Kbd>@</Kbd> in the box to name an agent that takes a
              text.
            </p>
          </ComboboxPopup>
        </Combobox>
      )}
    </div>
  )
}
