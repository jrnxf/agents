// The pending screens of the routes. Each one keeps the frame of its screen
// (the header, the paddings, the borders) and puts skeleton blocks where the
// data goes, so nothing moves when the data comes in.

import { cn } from "cn"

import { nowLabel } from "@/api/home-view"
import { PageHeader, SectionLabel, SidebarButton } from "@/components/page"
import { Marker, MarkerContent } from "@/components/ui/marker"
import { Skeleton } from "@/components/ui/skeleton"
import { agentGrid, recentGrid } from "@/routes/home"
import { FeedSkeleton } from "./runs-area"

/** Two lines of text: a value and a smaller note under it. */
function TwoLines({ top, bottom }: { top: string; bottom: string }) {
  return (
    <span className="grid gap-1.5 py-0.5">
      <Skeleton className={cn("h-3.5", top)} />
      <Skeleton className={cn("h-3", bottom)} />
    </span>
  )
}

export function HomeSkeleton() {
  return (
    <div data-screen="home" aria-busy className="flex h-full min-h-0 flex-col">
      <PageHeader title="Home" sub={nowLabel(new Date())} />
      <div className="min-h-0 flex-1 overflow-hidden px-6 pt-5 pb-8">
        <SectionLabel>Now</SectionLabel>
        <div className="mt-2 overflow-hidden rounded-xl border px-3.5 py-5 text-[0.8125rem]">
          <div className="flex h-5 items-center">
            <Skeleton className="h-3.5 w-64" />
          </div>
        </div>

        <SectionLabel className="mt-7">Agents</SectionLabel>
        <div className="mt-2 overflow-hidden rounded-xl border">
          <div className="min-w-[38rem]">
            <div
              className={cn(
                agentGrid,
                "border-b bg-subtle px-3.5 py-1.5 text-xs font-medium text-muted-foreground"
              )}
            >
              <span>Agent</span>
              <span>Trigger</span>
              <span>Next run</span>
              <span>Recent runs</span>
              <span className="text-right">Avg cost</span>
            </div>
            <div className="divide-y">
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className={cn(agentGrid, "px-3.5 py-2.5")}>
                  <TwoLines top="w-28" bottom="w-40" />
                  <Skeleton className="h-3.5 w-24" />
                  <TwoLines top="w-20" bottom="w-14" />
                  <TwoLines top="w-32" bottom="w-24" />
                  <Skeleton className="ml-auto h-3.5 w-12" />
                </div>
              ))}
            </div>
          </div>
        </div>

        <SectionLabel className="mt-7">Upcoming and recent</SectionLabel>
        <div className="mt-2 overflow-hidden rounded-xl border">
          <div className="min-w-[38rem] divide-y">
            {[0, 1, 2, 3, 4].map((row) => (
              <div
                key={row}
                className={cn(recentGrid, "h-9 px-3.5 text-[0.8125rem]")}
              >
                <Skeleton className="h-3.5 w-10" />
                <Skeleton className="h-3.5 w-16" />
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3.5 w-3/5" />
                <Skeleton className="ml-auto h-3.5 w-12" />
                <Skeleton className="ml-auto h-3.5 w-9" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * A screen that is a header and one list: Runs, Schedule and Machine. The
 * header is the real one, and the list holds the place of the rows.
 */
export function ListScreenSkeleton({
  screen,
  title,
}: {
  screen: string
  title: string
}) {
  return (
    <div
      data-screen={screen}
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title={title} />
      <div className="min-h-0 flex-1 overflow-hidden px-6 pt-5 pb-8">
        <div className="flex h-5 items-center">
          <Skeleton className="h-3 w-24" />
        </div>
        <div className="mt-2 divide-y overflow-hidden rounded-xl border">
          {["w-3/5", "w-2/5", "w-1/2", "w-2/3", "w-2/5", "w-1/2"].map(
            (width, row) => (
              <div key={row} className="flex h-11 items-center gap-3 px-3.5">
                <Skeleton className="size-4 rounded-full" />
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className={cn("h-3.5", width)} />
                <Skeleton className="ml-auto h-3.5 w-12" />
              </div>
            )
          )}
        </div>
      </div>
    </div>
  )
}

/** The agent page while the agent and its first runs load. */
export function AgentSkeleton({ agentId }: { agentId: string }) {
  return (
    <div data-screen="agent" aria-busy className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={<span className="font-mono text-sm">{agentId}</span>}
        sub={<Skeleton className="inline-block h-3.5 w-72 align-middle" />}
      />
      <div className="shrink-0 px-6 pt-3">
        <Skeleton className="h-8.5 w-65 rounded-lg" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-6 pt-4 pb-5">
        <FeedSkeleton />
      </div>
    </div>
  )
}

/** The run view while the run row and the first frames of its stream load. */
export function RunSkeleton() {
  return (
    <div data-screen="run" aria-busy className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b px-5 pt-3 pb-3">
        <div className="mx-auto w-full max-w-3xl">
          <div className="flex min-h-7 items-center gap-2">
            <SidebarButton />
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="ml-auto h-6 w-24 rounded-md" />
          </div>
          <div className="mt-1 flex h-6 items-center">
            <Skeleton className="h-4 w-80" />
          </div>
          <div className="mt-2 flex items-center gap-x-4">
            <Skeleton className="h-6 w-20 rounded-full" />
            {["w-20", "w-24", "w-28"].map((width) => (
              <span key={width} className="flex h-5 items-center">
                <Skeleton className={cn("h-3.5", width)} />
              </span>
            ))}
          </div>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-hidden px-5">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pt-[1.375rem] pb-5">
          <Marker variant="separator" className="text-xs">
            <MarkerContent>
              <span className="flex h-5 items-center">
                <Skeleton className="h-3 w-64" />
              </span>
            </MarkerContent>
          </Marker>
          <Skeleton className="mt-1.5 ml-auto h-10 w-40 rounded-2xl" />
          {[0, 1, 2].map((step) => (
            <div key={step} className="grid gap-2 py-1">
              <Skeleton className="h-3.5 w-1/3" />
              <Skeleton className="h-3.5 w-11/12" />
              <Skeleton className="h-3.5 w-3/4" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function UsageCardSkeleton() {
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-baseline justify-between">
        <Skeleton className="h-3.5 w-32" />
        <Skeleton className="h-3 w-24" />
      </div>
      <div className="mt-3 flex items-baseline gap-2">
        <Skeleton className="h-8 w-20" />
        <Skeleton className="h-3.5 w-32" />
      </div>
      <Skeleton className="mt-3 h-2 w-full rounded-full" />
      <div className="mt-3 border-t pt-3">
        <Skeleton className="h-3 w-3/4" />
      </div>
    </div>
  )
}

export function UsageSkeleton() {
  return (
    <div data-screen="usage" aria-busy className="flex h-full min-h-0 flex-col">
      <PageHeader title="Usage" sub={<Skeleton className="h-3.5 w-56" />} />
      <div className="@container/usage min-h-0 flex-1 overflow-hidden px-6 pt-5 pb-8">
        <div className="grid items-start gap-3 @2xl/usage:grid-cols-2">
          <UsageCardSkeleton />
          <UsageCardSkeleton />
        </div>
        <Skeleton className="mt-3 h-3 w-96 max-w-full" />
        <SectionLabel className="mt-7">Budget for each agent</SectionLabel>
        <div className="mt-2 overflow-hidden rounded-xl border">
          <div className="border-b bg-subtle px-3.5 py-1.5 text-xs">&nbsp;</div>
          <div className="divide-y">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="px-3.5 py-2.5">
                <TwoLines top="w-48" bottom="w-full" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
