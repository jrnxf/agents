// The chips under the new thread composer: the agents that start with no
// text, the one that ran last first. A chip starts a run at once. They fill
// one row at every width, and a "more" chip lists the rest, with a search.
// The row stays one row, and it saves its chips once they fit: the skeleton
// of the next visit draws the same chips at the same width, so no chip moves
// when the agents load. Only a fixed height keeps the heading of the
// centered column still when the chips come.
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
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { useMinute } from "@/hooks/use-minute"
import { recall, remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

import type { StartAgent } from "@/api/new-thread-view"

/** The time of a next run on a chip: "18:00" today, else "Fri 07:00". */
function whenLabel(atMs: number, nowMs: number): string {
  return nextLabel(atMs, nowMs).replace(/^Today /, "")
}

/**
 * The chips of the row at rest on the last visit, at the width it had. No
 * chips: the page had no row, at any width.
 */
const RUN_NOW_ROW = "new-thread-run-now-row"
type RunNowRow = {
  width: number
  chips: { name: string; at?: string }[]
  /** The agents of the more chip. 0: no more chip. */
  more: number
}

/**
 * Saves that the page has no row, when no agent starts with no text. The
 * skeleton of the next visit then draws no chips that the page never shows.
 */
export function useNoRunNowRow(none: boolean) {
  React.useEffect(() => {
    if (none) remember(RUN_NOW_ROW, { width: 0, chips: [], more: 0 })
  }, [none])
}

/** The row of the chips, in the page and in its skeleton. */
const runNowRow =
  "mx-auto flex w-full max-w-144 items-center justify-center gap-2"

/** The inside of a chip: the play mark, the name and the next run time. */
function ChipFace({
  name,
  at,
  pending = false,
}: {
  name: string
  at: string | undefined
  pending?: boolean
}) {
  return (
    <>
      <span className="flex text-muted-foreground">
        {pending ? (
          <Spinner className="size-2.5" />
        ) : (
          <PlayIcon aria-hidden className="size-2.5" />
        )}
      </span>
      <span data-agent-name className="truncate font-mono">
        {name}
      </span>
      {at !== undefined && (
        <span className="text-muted-foreground num">{at}</span>
      )}
    </>
  )
}

/** The inside of the more chip. */
function MoreFace({ more }: { more: number }) {
  return (
    <>
      {more} more
      <ChevronDownIcon aria-hidden className="size-3.5 opacity-60" />
    </>
  )
}

/**
 * One chip of the skeleton row: the real chip with its text hidden, under a
 * skeleton, so it has the width of the real one. It is inert: no focus, and
 * no screen reader reads it. A chip bar shrinks as a real chip does. The
 * more bar keeps its width, as the real more chip keeps the shrink-0 of
 * Button.
 */
function ChipBar({
  more = false,
  children,
}: {
  more?: boolean
  children: React.ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="chip"
      render={<span />}
      nativeButton={false}
      tabIndex={-1}
      inert
      className={cn("invisible relative", !more && "max-w-full min-w-0 shrink")}
    >
      {children}
      <span className="visible absolute -inset-px overflow-hidden rounded-full">
        <Skeleton className="size-full" />
      </span>
    </Button>
  )
}

/**
 * The row while the agents load. At the width of the last visit it draws
 * the chips of that visit, each as a ChipBar, so each bar has the place and
 * the width of the real chip. Else three bars that shrink to fit a narrow
 * row. The layout effect picks before the first paint, so no frame shows the
 * bars first. After a visit with no row it draws none.
 */
export function RunNowSkeleton() {
  const row = React.useRef<HTMLDivElement>(null)
  const [saved, setSaved] = React.useState<RunNowRow | null>(null)
  React.useLayoutEffect(() => {
    const node = row.current
    const last = recall<RunNowRow>(RUN_NOW_ROW)
    if (
      node !== null &&
      last !== null &&
      Array.isArray(last.chips) &&
      (last.chips.length === 0 || last.width === node.clientWidth)
    ) {
      setSaved(last)
    }
  }, [])
  // The page had no row: no bars, and no gap for them in the column.
  if (saved !== null && saved.chips.length === 0) return null
  return (
    <div ref={row} aria-hidden className={cn(runNowRow, "flex-nowrap")}>
      {saved === null ? (
        ["w-26", "w-31", "w-21"].map((width) => (
          <div
            key={width}
            className={cn("h-7 min-w-0 overflow-hidden rounded-full", width)}
          >
            <Skeleton className="size-full" />
          </div>
        ))
      ) : (
        <>
          {saved.chips.map((chip) => (
            <ChipBar key={chip.name}>
              <ChipFace name={chip.name} at={chip.at} />
            </ChipBar>
          ))}
          {saved.more > 0 && (
            <ChipBar more>
              <MoreFace more={saved.more} />
            </ChipBar>
          )}
        </>
      )}
    </div>
  )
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
  // The row that this tab wrote or read last. It is first read at the first
  // settle. Two tabs at two widths then do not write over each other at each
  // minute.
  const written = React.useRef<string | null>(null)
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
    // The skeleton of the next visit draws this row. Only a row that differs
    // from the last one this tab wrote or read is written, not the same row at
    // each minute.
    const rest = agents.length - fit.shown
    const settled: RunNowRow = {
      width: node.clientWidth,
      chips: agents.slice(0, fit.shown).map((agent) => {
        const at = next.get(agent.id)
        return at === undefined
          ? { name: agent.id }
          : { name: agent.id, at: whenLabel(at, now) }
      }),
      more: rest,
    }
    written.current ??= JSON.stringify(recall(RUN_NOW_ROW))
    const text = JSON.stringify(settled)
    if (written.current !== text) {
      written.current = text
      remember(RUN_NOW_ROW, settled)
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
  }, [fit, agents, next, now])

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
        aria-label={
          at === undefined
            ? `Run ${agent.id} now`
            : `Run ${agent.id} now, next run ${whenLabel(at, now)}`
        }
        title={cut.has(agent.id) ? agent.id : undefined}
        disabled={pending !== null}
        onClick={() => onRun(agent)}
      >
        <ChipFace
          name={agent.id}
          at={at === undefined ? undefined : whenLabel(at, now)}
          pending={pending === agent.id}
        />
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
      className={cn(runNowRow, shown <= 1 ? "flex-nowrap" : "flex-wrap")}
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
            <MoreFace more={rest.length} />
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
