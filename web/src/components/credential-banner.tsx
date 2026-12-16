// The console banner of the paused pools (credential health spec 4.7, issue
// 05). One 36px band for each paused pool, plan first: the fact, "More info"
// and "Check now". The panel of "More info" holds what can grow: the fix,
// the last check, the pause time and the waiting agents.

import { ChevronDownIcon, TriangleAlertIcon } from "lucide-react"
import * as React from "react"

import { credentialBand } from "@/api/credential-view"
import { useCredentialCheck } from "@/api/queries"
import { usePausedPools } from "@/app/live-runs"
import { panelMotion } from "@/components/ai/panel-motion"
import { Mono } from "@/components/page"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type { ApiCredentialPause } from "@platform/http/api-types"

// The time of the grow and the shrink of a band.
const presenceMs = 200

/**
 * "Check now". The label and the spinner both stay in the DOM, so the width
 * never changes. While the check runs, the label blurs out as the spinner
 * fades in.
 */
function CheckNow({ pool }: { pool: ApiCredentialPause["pool"] }) {
  const { dispatch } = usePausedPools()
  const check = useCredentialCheck()
  const running = check.isPending
  return (
    <Button
      variant="destructive"
      size="xs"
      data-slot="check-now"
      aria-busy={running}
      onClick={() => {
        if (running) return
        check.mutate(pool, {
          onSuccess: (answer) =>
            dispatch({ type: "checked", pool, pause: answer.pause }),
          onError: () =>
            toast.add({
              title: "The check did not run",
              description: "Try again.",
              timeout: 8_000,
            }),
        })
      }}
      className="relative"
    >
      <span
        className={cn(
          "transition duration-150 ease-out-strong",
          running && "opacity-0 blur-xs",
        )}
      >
        Check now
      </span>
      <span
        aria-hidden={!running}
        className={cn(
          "absolute inset-0 grid place-items-center transition-opacity duration-150 ease-out-strong",
          running ? "opacity-100" : "opacity-0",
        )}
      >
        <Spinner className="size-3" />
      </span>
    </Button>
  )
}

function Band({ pause }: { pause: ApiCredentialPause }) {
  const view = credentialBand(pause, useNow())
  return (
    <div
      role="alert"
      data-slot="credential-banner"
      data-pool={pause.pool}
      className="border-b border-destructive/20 bg-destructive/6 text-ui leading-5 dark:bg-destructive/10"
    >
      <Collapsible>
        <div className="flex min-h-9 items-center gap-2.5 px-6 py-1.5">
          <TriangleAlertIcon className="size-3.5 shrink-0 text-destructive" />
          <p className="min-w-0 flex-1 truncate font-medium text-destructive num @max-2xl/banner:whitespace-normal">
            {view.fact}
          </p>
          <span className="text-muted-foreground">
            <CollapsibleTrigger
              render={<Button variant="ghost" size="xs" />}
              className="group/more"
            >
              <span className="@max-2xl/banner:sr-only">More info</span>
              <ChevronDownIcon
                aria-hidden
                className="transition-transform duration-200 ease-out-strong group-data-[panel-open]/more:rotate-180"
              />
            </CollapsibleTrigger>
          </span>
          <CheckNow pool={pause.pool} />
        </div>
        <CollapsibleContent render={<div className={panelMotion} />}>
          <dl className="grid max-w-[80ch] grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5 px-6 pb-2.5 pl-12 text-xs leading-5 @max-sm/banner:grid-cols-1">
            <dt className="text-muted-foreground">Fix</dt>
            <dd className="text-foreground">
              Put a new{" "}
              <Mono className="text-xs [overflow-wrap:anywhere]">
                {view.variable}
              </Mono>{" "}
              in the deploy vault and deploy.
            </dd>
            <dt className="text-muted-foreground">Last check</dt>
            <dd className="[overflow-wrap:anywhere] num">{view.lastCheck}</dd>
            <dt className="text-muted-foreground">Paused</dt>
            <dd className="num">{view.pausedAt}</dd>
            <dt className="text-muted-foreground">Agents</dt>
            <dd>{view.agents}</dd>
          </dl>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

type Shown = { pause: ApiCredentialPause; leaving: boolean }

/**
 * The bands on screen: the open pauses, and for 200ms each pause that
 * closed, so it can shrink away with its last text. The closed pauses are
 * found during the render, so a band never unmounts before it shrinks.
 */
function useShown(pools: ApiCredentialPause[]): Shown[] {
  const [last, setLast] = React.useState(pools)
  const [leaving, setLeaving] = React.useState<ApiCredentialPause[]>([])
  const open = (pool: ApiCredentialPause["pool"]) =>
    pools.some((pause) => pause.pool === pool)
  if (last !== pools) {
    setLast(pools)
    const gone = last.filter((old) => !open(old.pool))
    setLeaving((now) => [
      ...now.filter(
        (old) => !open(old.pool) && !gone.some((g) => g.pool === old.pool),
      ),
      ...gone,
    ])
  }
  React.useEffect(() => {
    if (leaving.length === 0) return
    const timer = setTimeout(() => setLeaving([]), presenceMs)
    return () => clearTimeout(timer)
  }, [leaving])
  const shown: Shown[] = [
    ...pools.map((pause) => ({ pause, leaving: false })),
    ...leaving
      .filter((old) => !open(old.pool))
      .map((pause) => ({ pause, leaving: true })),
  ]
  return shown.toSorted(
    (a, b) => Number(a.pause.pool === "api") - Number(b.pause.pool === "api"),
  )
}

/**
 * One band for each paused pool, above the page. A band grows in from 0
 * height (200ms, strong ease-out), so the page moves down once and
 * smoothly, and it shrinks away the same way when its pool resumes.
 */
export function CredentialBanner() {
  const { pools } = usePausedPools()
  const shown = useShown(pools)
  if (shown.length === 0) return null
  return (
    <div className="@container/banner shrink-0">
      {shown.map(({ pause, leaving }) => (
        <div
          key={pause.pool}
          inert={leaving}
          className={cn(
            "grid transition-all duration-200 ease-out-strong motion-reduce:transition-none starting:grid-rows-[0fr] starting:opacity-0",
            leaving ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]",
          )}
        >
          <div className="min-h-0 overflow-hidden">
            <Band pause={pause} />
          </div>
        </div>
      ))}
    </div>
  )
}
