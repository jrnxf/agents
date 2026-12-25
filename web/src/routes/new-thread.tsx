// The new thread page (app shape spec 4.2 and 6.1). The app opens on it: a
// heading over one centered composer, and chips under it that start the
// agents that take no text.
import { useQuery } from "@tanstack/react-query"
import { useNavigate, useRouterState } from "@tanstack/react-router"
import * as React from "react"

import {
  chipAgents,
  chipOrder,
  nextRuns,
  repositoryMode,
  textAgents,
  type StartAgent,
} from "@/api/new-thread-view"
import {
  scheduleQuery,
  useRecentRuns,
  useStartRun,
  useSuspenseAgents,
} from "@/api/queries"
import { Leaf } from "@/components/brand"
import {
  NewThreadComposer,
  type ComposerHandle,
} from "@/components/new-thread/composer"
import { RunNow, useNoRunNowRow } from "@/components/new-thread/run-now"
import { PageHeader } from "@/components/page"

/** The heading over the composer. The skeleton draws the same one. */
export function NewThreadHero() {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <span className="flex size-10 items-center justify-center rounded-xl bg-muted">
        <Leaf className="size-6" />
      </span>
      <h2 className="text-2xl font-semibold tracking-tight text-balance">
        What should we work on?
      </h2>
    </div>
  )
}

/** The column of the page: the hero, the composer and the chips. */
export const newThreadColumn = "my-auto flex w-full max-w-160 flex-col gap-6"

export function NewThreadScreen({ agent }: { agent: string | undefined }) {
  const { data: entries } = useSuspenseAgents()
  const agents = React.useMemo(() => textAgents(entries), [entries])
  const chips = React.useMemo(() => chipAgents(entries), [entries])
  useNoRunNowRow(chips.length === 0)
  const root = React.useRef<HTMLDivElement>(null)
  const composer = React.useRef<ComposerHandle>(null)
  // The "New thread" row and the N key ask for the focus. A first load and
  // a link leave it on the page, so the one-key shortcuts still work. The
  // field takes it with no scroll: the page must open at its top.
  const focusKey = useRouterState({
    select: (s) =>
      s.location.state.startFocus === true ? s.location.state.key : null,
  })
  React.useEffect(() => {
    if (focusKey !== null) composer.current?.focus()
  }, [focusKey])

  return (
    <div
      ref={root}
      data-screen="new-thread"
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="New thread" />
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6 pt-6 pb-16">
        <div className={newThreadColumn}>
          <NewThreadHero />
          {agents.length > 0 || chips.length > 0 ? (
            <>
              {agents.length > 0 ? (
                <NewThreadComposer
                  ref={composer}
                  agents={agents}
                  agent={agent}
                  root={root}
                />
              ) : (
                <p className="text-center text-ui text-muted-foreground">
                  No agent takes a text. Run one of these.
                </p>
              )}
              <Chips
                chips={chips}
                onAskRepository={(chip) =>
                  composer.current?.askRepository(chip)
                }
              />
            </>
          ) : (
            <p className="text-center text-ui text-muted-foreground">
              No agent can start by hand. Give an agent a manual trigger to
              start a thread here.
            </p>
          )}
        </div>
      </div>
    </div>
  )
}

function Chips({
  chips,
  onAskRepository,
}: {
  chips: StartAgent[]
  onAskRepository: (agent: StartAgent) => void
}) {
  const navigate = useNavigate()
  const start = useStartRun()
  const schedule = useQuery(scheduleQuery)
  const recent = useRecentRuns(chips.map((a) => a.id))
  // The order holds once the runs are here, so a chip does not move under
  // the pointer when a run ends.
  const [order, setOrder] = React.useState<StartAgent[] | null>(null)
  if (order === null && !recent.pending) setOrder(chipOrder(chips, recent.runs))
  const next = React.useMemo(
    () => nextRuns(schedule.data?.schedules ?? []),
    [schedule.data],
  )
  if (chips.length === 0) return null
  const shown = order ?? chips
  return (
    <div className="flex flex-col gap-2">
      <RunNow
        agents={shown}
        next={next}
        pending={start.isPending ? (start.variables?.agentId ?? null) : null}
        onRun={(agent) => {
          if (repositoryMode(agent).kind === "pick") {
            onAskRepository(agent)
            return
          }
          start.mutate(
            { agentId: agent.id },
            {
              onSuccess: ({ run }) =>
                void navigate({
                  to: "/threads/$threadId",
                  params: { threadId: run.chain },
                }),
            },
          )
        }}
      />
      {start.error && (
        <p role="alert" className="text-center text-xs text-destructive">
          {start.error.message}
        </p>
      )}
    </div>
  )
}
