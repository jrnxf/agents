// The @ menu of the new thread composer: "@" and a word in the box name an
// agent. The text field keeps the focus, as in a combobox, so the composer
// sends each key of the field to `handleKey` first. The parent must be
// `relative`: the menu sits above it, at its full width.
import * as React from "react"

import { cn } from "@/lib/utils"

import type { StartAgent } from "@/api/new-thread-view"

export type MentionMenuHandle = {
  /** Takes a key of the field. True when the menu used it. */
  handleKey: (event: React.KeyboardEvent) => boolean
}

// The text before the caret ends with an @ word: "@", "@pr-ag".
export const MENTION_WORD = /(?:^|\s)@([\w-]*)$/

/** The agents whose id holds the query, the ids that start with it first. */
export function filterAgents(
  agents: readonly StartAgent[],
  query: string,
): StartAgent[] {
  const q = query.toLowerCase()
  const starts = agents.filter((a) => a.id.startsWith(q))
  const holds = agents.filter((a) => !a.id.startsWith(q) && a.id.includes(q))
  return [...starts, ...holds]
}

export function MentionMenu({
  ref,
  id,
  agents,
  query,
  onPick,
  onClose,
  onActiveChange,
}: {
  ref: React.Ref<MentionMenuHandle>
  /** The id of the list, for `aria-controls` on the field. */
  id: string
  agents: readonly StartAgent[]
  query: string
  onPick: (agent: StartAgent) => void
  onClose: () => void
  onActiveChange: (optionId: string | undefined) => void
}) {
  const matches = filterAgents(agents, query)
  const [moved, setMoved] = React.useState({ query, active: 0 })
  if (moved.query !== query) setMoved({ query, active: 0 })
  const active = Math.min(moved.active, matches.length - 1)
  const optionId = (agent: StartAgent) => `${id}-${agent.id}`
  const activeAgent = matches[active]

  const reportActive = React.useEffectEvent(onActiveChange)
  const activeId = activeAgent === undefined ? undefined : optionId(activeAgent)
  React.useEffect(() => {
    reportActive(activeId)
    return () => reportActive(undefined)
  }, [activeId])

  React.useImperativeHandle(
    ref,
    () => ({
      handleKey(event) {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
          return false
        if (event.key === "Escape") {
          event.preventDefault()
          onClose()
          return true
        }
        if (matches.length === 0) return false
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault()
          const step = event.key === "ArrowDown" ? 1 : -1
          setMoved({
            query,
            active: (active + step + matches.length) % matches.length,
          })
          return true
        }
        if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
          if (activeAgent === undefined) return false
          event.preventDefault()
          onPick(activeAgent)
          return true
        }
        return false
      },
    }),
    [active, activeAgent, matches.length, onClose, onPick, query],
  )

  return (
    <div
      data-slot="mention-menu"
      className="absolute inset-x-0 bottom-full z-20 mb-1.5 animate-in overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 fade-in-0 slide-in-from-bottom-2"
    >
      <p className="px-2.5 pt-2 pb-1 text-xs font-medium text-muted-foreground">
        Agents
      </p>
      {matches.length === 0 ? (
        <p className="px-2.5 pb-2 text-xs text-muted-foreground">
          No agent that takes a text has this name.
        </p>
      ) : (
        <div
          id={id}
          role="listbox"
          aria-label="Agents"
          className="flex max-h-64 flex-col overflow-y-auto p-1"
        >
          {matches.map((agent, index) => (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- the text field keeps the focus and its keys pick (aria-activedescendant)
            <div
              key={agent.id}
              id={optionId(agent)}
              role="option"
              aria-selected={index === active}
              // A press must not take the focus from the field.
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => {
                if (index !== active) setMoved({ query, active: index })
              }}
              onClick={() => onPick(agent)}
              className={cn(
                "flex min-h-8 cursor-default flex-col justify-center rounded-md px-2 py-1",
                index === active && "bg-accent text-accent-foreground",
              )}
            >
              <span className="font-mono text-xs">{agent.id}</span>
              {agent.description !== "" && (
                <span className="truncate text-xs text-muted-foreground">
                  {agent.description}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
