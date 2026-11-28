// The pending screens of the routes. Each one keeps the frame of its screen
// (the header, the paddings, the borders) and puts skeleton blocks where the
// data goes, so nothing moves when the data comes in.

import { cn } from "cn"

import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader, SectionLabel } from "./screens"

const homeGrid =
  "grid grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.2fr)_4.5rem] items-center gap-x-4"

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
      <PageHeader title="Home">
        <Skeleton className="h-7 w-26 rounded-md" />
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-hidden px-6 pt-5 pb-8">
        <SectionLabel>Now</SectionLabel>
        <div className="mt-2 overflow-hidden rounded-xl border px-3.5 py-5">
          <Skeleton className="h-3.5 w-64" />
        </div>

        <SectionLabel className="mt-7">Agents</SectionLabel>
        <div className="mt-2 overflow-hidden rounded-xl border">
          <div
            className={cn(
              homeGrid,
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
              <div key={row} className={cn(homeGrid, "px-3.5 py-2.5")}>
                <TwoLines top="w-28" bottom="w-40" />
                <Skeleton className="h-3.5 w-24" />
                <TwoLines top="w-20" bottom="w-14" />
                <TwoLines top="w-32" bottom="w-24" />
                <Skeleton className="ml-auto h-3.5 w-12" />
              </div>
            ))}
          </div>
        </div>

        <SectionLabel className="mt-7">Recent</SectionLabel>
        <div className="mt-2 divide-y overflow-hidden rounded-xl border">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex items-center gap-3 px-3.5 py-2.5">
              <Skeleton className="h-3.5 w-12" />
              <Skeleton className="h-3.5 w-56" />
              <Skeleton className="ml-auto h-3.5 w-14" />
            </div>
          ))}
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
      >
        <Skeleton className="h-3.5 w-40" />
        <Skeleton className="h-7 w-26 rounded-md" />
      </PageHeader>
      <div className="shrink-0 px-6 pt-3">
        <Skeleton className="h-9 w-72 rounded-lg" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-6 pt-4 pb-5">
        <div className="flex h-7 items-center gap-1.5">
          {["w-14", "w-24", "w-18"].map((width) => (
            <Skeleton key={width} className={cn("h-7 rounded-full", width)} />
          ))}
        </div>
        <div className="mt-3 min-h-0 flex-1 overflow-hidden rounded-xl border px-3 py-3">
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <div
              key={row}
              className="grid grid-cols-[3rem_1.25rem_minmax(0,1fr)] items-start gap-x-2.5 py-2"
            >
              <Skeleton className="mt-1 h-3 w-10" />
              <Skeleton className="mt-0.5 size-5 rounded-full" />
              <TwoLines
                top={row % 2 === 0 ? "w-3/5" : "w-2/5"}
                bottom={row % 3 === 0 ? "w-1/3" : "w-1/4"}
              />
            </div>
          ))}
        </div>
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
            <Skeleton className="h-3.5 w-36" />
            <Skeleton className="ml-auto h-6 w-16 rounded-md" />
          </div>
          <Skeleton className="mt-1.5 h-4.5 w-80" />
          <div className="mt-2.5 flex gap-4">
            {["w-20", "w-16", "w-24", "w-14"].map((width) => (
              <Skeleton key={width} className={cn("h-3.5", width)} />
            ))}
          </div>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-hidden px-5 pt-6">
        <div className="mx-auto grid w-full max-w-3xl gap-6">
          <Skeleton className="ml-auto h-12 w-2/3 rounded-2xl" />
          {[0, 1, 2].map((step) => (
            <div key={step} className="grid gap-2">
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
