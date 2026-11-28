// The Machine screen (spec 7): the health of the host. Three hero cards hold
// the values that limit how many agents can run (CPU, memory, live runs).
// Four small cards hold the rest. Each card has a 24 h sparkline.
import * as React from "react"
import type { MachineResponse } from "@platform/http/api-types"

import { cn } from "@/lib/utils"
import {
  agoWords,
  diskState,
  formatBytes,
  sparkline,
  uptimeWords,
} from "@/api/machine-view"
import { useSuspenseMachine } from "@/api/queries"
import { PageHeader } from "@/components/page"
import { Badge } from "@/components/ui/badge"
import { useNow } from "@/hooks/use-now"

const WINDOW_MS = 24 * 3_600_000
/** One sample comes each 5 minutes. A longer gap is a stop of the service. */
const GAP_MS = 7.5 * 60_000

export const heroGrid =
  "grid grid-cols-[repeat(auto-fit,minmax(min(100%,12.5rem),1fr))] gap-3"
export const smallGrid =
  "mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,9.375rem),1fr))] gap-3"

/** The line of a series in a 100 by 40 box, with a pale area under it. */
function Spark({
  path,
  area = false,
  className,
}: {
  path: { line: string; area: string }
  area?: boolean
  className?: string
}) {
  return (
    <svg
      data-sparkline
      aria-hidden
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      className={cn("block text-foreground/70", className)}
    >
      {area && <path d={path.area} fill="currentColor" fillOpacity={0.08} />}
      <path
        d={path.line}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

export const cardBase = "rounded-xl border bg-card"

function HeroCard({
  name,
  title,
  meta,
  value,
  unit,
  chart,
  note,
}: {
  name: string
  title: string
  meta: React.ReactNode
  value: React.ReactNode
  unit: React.ReactNode
  chart: React.ReactNode
  note: React.ReactNode
}) {
  return (
    <section
      data-card={name}
      data-slot="machine-card"
      aria-label={title}
      className={cn(cardBase, "flex flex-col p-4")}
    >
      <div className="flex h-5 items-baseline justify-between gap-2">
        <span className="text-[0.8125rem] font-medium">{title}</span>
        <span className="text-xs text-muted-foreground num">{meta}</span>
      </div>
      <div className="mt-3 flex items-baseline gap-2">
        <span
          data-value={name}
          className="text-4xl leading-10 font-medium tracking-tight num"
        >
          {value}
        </span>
        <span className="text-[0.8125rem] text-muted-foreground">{unit}</span>
      </div>
      <div className="mt-3 h-10">{chart}</div>
      <p className="mt-3 min-h-[3.3125rem] border-t pt-3 text-xs leading-5 text-muted-foreground">
        {note}
      </p>
    </section>
  )
}

function SmallCard({
  name,
  title,
  meta,
  value,
  unit,
  chart,
}: {
  name: string
  title: string
  meta?: React.ReactNode
  value: React.ReactNode
  unit?: React.ReactNode
  chart: React.ReactNode
}) {
  return (
    <section
      data-card={name}
      data-slot="machine-card"
      aria-label={title}
      className={cn(cardBase, "flex flex-col gap-1.5 px-4 py-3")}
    >
      <div className="flex min-h-5 items-center justify-between gap-2">
        <span className="text-[0.8125rem] font-medium">{title}</span>
        <span className="text-xs text-muted-foreground num">{meta}</span>
      </div>
      <div className="flex items-end justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap">
          <span className="text-lg leading-6 font-medium num">{value}</span>
          {unit && (
            <span className="text-[0.8125rem] text-muted-foreground">
              {unit}
            </span>
          )}
        </div>
        <div className="h-6 w-[4.5rem] shrink-0">{chart}</div>
      </div>
    </section>
  )
}

function Flag({
  children,
  tone,
}: {
  children: React.ReactNode
  tone: "attn" | "bad"
}) {
  return (
    <Badge
      variant={tone === "bad" ? "destructive" : "secondary"}
      className={tone === "attn" ? "bg-attn-soft text-attn" : undefined}
    >
      {children}
    </Badge>
  )
}

const seconds = (n: number) => (n < 60 ? `${n} s` : `${Math.round(n / 60)} min`)

export function MachineScreen() {
  const { data, dataUpdatedAt } = useSuspenseMachine()
  const now = useNow()
  return (
    <div data-screen="machine" className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Machine"
        sub={`updated ${agoWords(now - dataUpdatedAt)}`}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        <Cards data={data} />
      </div>
    </div>
  )
}

function Cards({ data }: { data: MachineResponse }) {
  const endMs = Date.parse(data.at)
  const spark = (
    pick: Parameters<typeof sparkline>[1],
    options: { zero?: boolean; gapMs?: number } = {}
  ) => sparkline(data.samples, pick, { endMs, windowMs: WINDOW_MS, ...options })
  const peak = (pick: (s: (typeof data.samples)[number]) => number) =>
    Math.max(...data.samples.map(pick))
  const low = (pick: (s: (typeof data.samples)[number]) => number) =>
    Math.min(...data.samples.map(pick))
  const has = data.samples.length > 0
  const disk = data.disk ? diskState(data.disk) : null
  const restarted = data.uptime.seconds < 86_400
  return (
    <>
      <div className={heroGrid}>
        <HeroCard
          name="cpu"
          title="CPU"
          meta={`${data.cpu.cpus} ${data.cpu.cpus === 1 ? "CPU" : "CPUs"}`}
          value={data.cpu.load1.toFixed(2)}
          unit="load, 1 min"
          chart={
            <Spark
              area
              className="size-full"
              path={spark((s) => s.load1, { zero: true })}
            />
          }
          note={
            has
              ? `The peak of 24 h is ${peak((s) => s.load1).toFixed(2)}. The load over 5 min is ${data.cpu.load5.toFixed(2)}, over 15 min ${data.cpu.load15.toFixed(2)}.`
              : "No sample yet."
          }
        />
        <HeroCard
          name="memory"
          title="Memory"
          meta={`${formatBytes(data.memory.totalBytes)} in all`}
          value={formatBytes(data.memory.freeBytes)}
          unit="free"
          chart={
            <Spark
              area
              className="size-full"
              path={spark((s) => s.freeMemoryBytes)}
            />
          }
          note={
            has
              ? `The lowest of 24 h is ${formatBytes(low((s) => s.freeMemoryBytes))}. The service uses ${formatBytes(data.memory.serviceBytes)}.`
              : "No sample yet."
          }
        />
        <HeroCard
          name="runs"
          title="Live runs"
          meta={`limit ${data.runs.limit}`}
          value={`${data.runs.live} of ${data.runs.limit}`}
          unit="run now"
          chart={
            <Spark
              area
              className="size-full"
              path={spark((s) => s.liveRuns, { zero: true })}
            />
          }
          note={
            has
              ? `The peak of 24 h is ${peak((s) => s.liveRuns)}. A run above the limit waits in the queue.`
              : "No sample yet."
          }
        />
      </div>

      <div className={smallGrid}>
        <SmallCard
          name="disk"
          title="Disk"
          meta={disk?.low ? <Flag tone="attn">Low</Flag> : undefined}
          value={data.disk ? formatBytes(data.disk.freeBytes) : "No data"}
          unit={disk ? `free, ${disk.percent}%` : undefined}
          chart={
            <Spark className="size-full" path={spark((s) => s.diskFreeBytes)} />
          }
        />
        <SmallCard
          name="postgres"
          title="Postgres"
          meta={
            data.postgres.up ? (
              `version ${data.postgres.version}`
            ) : (
              <Flag tone="bad">Down</Flag>
            )
          }
          value={
            data.postgres.up ? formatBytes(data.postgres.sizeBytes) : "Down"
          }
          chart={<Spark className="size-full" path={spark((s) => s.dbBytes)} />}
        />
        <SmallCard
          name="queue"
          title="Job queue"
          meta={
            data.queue.oldestWaitSeconds !== null
              ? `oldest ${seconds(data.queue.oldestWaitSeconds)}`
              : undefined
          }
          value={data.queue.queued}
          unit={data.queue.queued === 1 ? "job waits" : "jobs wait"}
          chart={
            <Spark
              className="size-full"
              path={spark((s) => s.queuedRuns, { zero: true })}
            />
          }
        />
        <SmallCard
          name="uptime"
          title="Uptime"
          meta={restarted ? <Flag tone="attn">Restarted</Flag> : undefined}
          value={uptimeWords(data.uptime.seconds)}
          unit={data.version ? `v${data.version}` : undefined}
          chart={
            // The service writes a sample only while it runs, so a gap in the
            // samples is a stop of the service.
            <Spark
              className="size-full"
              path={spark(() => 1, { gapMs: GAP_MS })}
            />
          }
        />
      </div>
    </>
  )
}
