// The Machine screen (spec 7): the health of the host. Three hero cards hold
// the values that limit how many agents can run (CPU, memory, live runs).
// Four small cards hold the rest. Each card has a 24 h sparkline.
import * as React from "react"
import type {
  ApiMachineSample,
  ApiSandboxes,
  MachineResponse,
} from "@platform/http/api-types"

import { cn } from "@/lib/utils"
import {
  agoWords,
  diskState,
  formatBytes,
  sandboxCard,
  sparkBars,
  sparkline,
  uptimeLine,
  uptimeWords,
} from "@/api/machine-view"
import { useSuspenseMachine } from "@/api/queries"
import { PageHeader } from "@/components/page"
import { Meter } from "@/components/run/status"
import { Badge } from "@/components/ui/badge"
import { useNow } from "@/hooks/use-now"

const WINDOW_MS = 24 * 3_600_000
/** One sample comes each 5 minutes. A longer gap is a stop of the service. */
const GAP_MS = 7.5 * 60_000
/** The bars of a count: one for 30 minutes in a hero card, one for an hour. */
const HERO_BARS = 48
const SMALL_BARS = 24
/** The points of a line: one for 15 minutes in a hero card, one for 30. */
const HERO_POINTS = 96
const SMALL_POINTS = 48

// Three hero cards in a row, or one under the other. Four small cards in a
// row, or two by two. A row never ends with one card alone.
export const machinePane = "@container/machine min-h-0 flex-1 px-6 pt-5 pb-8"
export const heroGrid = "grid grid-cols-1 gap-3 @[40rem]/machine:grid-cols-3"
export const smallGrid =
  "mt-3 grid grid-cols-2 gap-3 @[40rem]/machine:grid-cols-4"

// The parts of the two cards. The skeleton of the screen uses them too, so
// its cards have the size of the real ones.
export const machineCard = {
  hero: "flex flex-col rounded-xl border bg-card p-4",
  small: "@container/card rounded-xl border bg-card px-3.5 py-3",
  head: "flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5",
  title: "text-[0.8125rem] leading-5 font-medium whitespace-nowrap",
  meta: "text-xs leading-5 whitespace-nowrap text-muted-foreground num",
  heroValue: "mt-3 flex flex-wrap items-baseline gap-x-2",
  heroChart: "mt-3 h-11",
  heroNote:
    "mt-2.5 border-t pt-2.5 text-xs leading-5 text-pretty text-muted-foreground num",
  smallValue: "mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1",
  // A narrow card has the chart on its own line, as wide as the card.
  smallChart:
    "h-5 shrink-0 basis-full @[12.5rem]/card:ml-auto @[12.5rem]/card:w-18 @[12.5rem]/card:basis-auto",
}

// The parts of the Sandboxes card: two halves, side by side, or one under
// the other in a narrow card. The skeleton uses them too.
export const sandboxesCard = {
  card: "@container/sandboxes col-span-2 rounded-xl border bg-card px-3.5 py-3",
  halves: "grid grid-cols-1 gap-x-3.5 @md/sandboxes:grid-cols-2",
  second:
    "mt-2.5 border-t pt-1 @md/sandboxes:mt-0 @md/sandboxes:border-t-0 @md/sandboxes:border-l @md/sandboxes:pt-0 @md/sandboxes:pl-3.5",
  // The meter has its own line in both halves, so the halves agree.
  meter: "mt-1 mb-0.5 basis-full",
}

/** The sentences under the hero charts. The skeleton has their length. */
export const heroNote = {
  cpu: (peak: string, load5: string, load15: string) =>
    `The peak of 24 h is ${peak}. The load over 5 min is ${load5}, over 15 min ${load15}.`,
  memory: (low: string, service: string) =>
    `The lowest of 24 h is ${low}. The service uses ${service}.`,
  runs: (peak: string) =>
    `The peak of 24 h is ${peak}. A run above the limit waits in the queue.`,
}

const sparkBox = "block size-full text-foreground/70"

/** The line of a measured value in a 100 by 40 box, with a pale area under it. */
function LineSpark({
  line,
  area,
}: {
  line: string
  /** The area under the line, for an amount that counts from zero. */
  area?: string
}) {
  return (
    <svg
      data-sparkline="line"
      aria-hidden
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      // A point at the edge of the box keeps its whole stroke.
      className={cn(sparkBox, "overflow-visible")}
    >
      {area && <path d={area} fill="currentColor" fillOpacity={0.08} />}
      <path
        d={line}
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

/**
 * A count as thin bars with gaps. Each bar is the peak of its part of the
 * day. A part with no run has a low mark, and a part with no sample has
 * none. The bars keep their width when the card grows.
 */
function BarSpark({
  bars,
  width,
}: {
  bars: (number | null)[]
  /** The width of a bar, in px. */
  width: number
}) {
  const step = 100 / bars.length
  return (
    <svg
      data-sparkline="bars"
      aria-hidden
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      className={sparkBox}
      stroke="currentColor"
      strokeWidth={width}
      strokeLinecap="round"
    >
      {bars.map((share, index) => {
        if (share === null) return null
        const x = (index + 0.5) * step
        return (
          <line
            key={index}
            data-bar={share > 0 ? "run" : "none"}
            x1={x}
            x2={x}
            y1={40}
            // The top stays 4 under the edge, for the round end of the bar.
            y2={share > 0 ? 40 - Math.max(share * 36, 4) : 39}
            strokeOpacity={share > 0 ? 1 : 0.3}
            vectorEffect="non-scaling-stroke"
          />
        )
      })}
    </svg>
  )
}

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
      className={machineCard.hero}
    >
      <div className={machineCard.head}>
        <h4 className={machineCard.title}>{title}</h4>
        <span className={machineCard.meta}>{meta}</span>
      </div>
      <div className={machineCard.heroValue}>
        <span
          data-value={name}
          className="text-4xl leading-10 font-medium tracking-tight whitespace-nowrap num"
        >
          {value}
        </span>
        <span className="text-[0.8125rem] whitespace-nowrap text-muted-foreground">
          {unit}
        </span>
      </div>
      <div className={machineCard.heroChart}>{chart}</div>
      <p className={machineCard.heroNote}>{note}</p>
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
      className={machineCard.small}
    >
      <div className={machineCard.head}>
        <h4 className={machineCard.title}>{title}</h4>
        {meta && <span className={machineCard.meta}>{meta}</span>}
      </div>
      <div className={machineCard.smallValue}>
        <span className="text-lg leading-6 font-medium whitespace-nowrap num">
          {value}
        </span>
        {unit && (
          <span className="text-xs whitespace-nowrap text-muted-foreground num">
            {unit}
          </span>
        )}
        <div className={machineCard.smallChart}>{chart}</div>
      </div>
    </section>
  )
}

/** One number of the Sandboxes card, with a meter of it against its top. */
function SandboxValue({
  name,
  value,
  unit,
  percent,
  label,
}: {
  name: string
  value: React.ReactNode
  unit: string
  percent: number
  /** The name of the meter, for a screen reader. */
  label: string
}) {
  return (
    <div className={machineCard.smallValue}>
      <span
        data-value={name}
        className="text-lg leading-6 font-medium whitespace-nowrap num"
      >
        {value}
      </span>
      <span className="text-xs whitespace-nowrap text-muted-foreground num">
        {unit}
      </span>
      <Meter value={percent} label={label} className={sandboxesCard.meter} />
    </div>
  )
}

/**
 * The sandboxes of the runs (M4 8, E5): one card, two halves under one
 * title. One half is the memory: the live sandboxes against the number that
 * fits. The other is the disk of the container storage. A failed run keeps
 * its disk and no memory, so the two halves differ.
 */
function SandboxesCard({ sandboxes }: { sandboxes: ApiSandboxes }) {
  const card = sandboxCard(sandboxes)
  return (
    <section
      data-card="sandboxes"
      data-slot="machine-card"
      aria-label="Sandboxes"
      className={sandboxesCard.card}
    >
      <div className={machineCard.head}>
        <h4 className={machineCard.title}>Sandboxes</h4>
        <span className={machineCard.meta}>{card.meta}</span>
      </div>
      <div className={sandboxesCard.halves}>
        <div>
          <SandboxValue
            name="sandboxes-live"
            value={card.live}
            unit={card.liveUnit}
            percent={card.livePercent}
            label="Sandboxes that run"
          />
        </div>
        <div className={sandboxesCard.second}>
          {card.disk === null ? (
            <div className={machineCard.smallValue}>
              <span className="text-lg leading-6 font-medium whitespace-nowrap">
                No data
              </span>
              <span className="text-xs text-muted-foreground">
                Podman did not answer
              </span>
            </div>
          ) : (
            <SandboxValue
              name="sandboxes-disk"
              value={card.disk.value}
              unit={card.disk.unit}
              percent={card.disk.percent}
              label="Disk of the container storage"
            />
          )}
        </div>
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

/** The age of the data. It keeps its own tick, so the cards do not redraw. */
function Updated({ at }: { at: number }) {
  return <>updated {agoWords(useNow() - at)}</>
}

export function MachineScreen() {
  const { data, dataUpdatedAt } = useSuspenseMachine()
  return (
    <div data-screen="machine" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Machine" sub={<Updated at={dataUpdatedAt} />} />
      {/* The cards have no control, so the pane takes the focus itself. Then
          the arrow keys scroll it. */}
      <div
        tabIndex={0}
        role="region"
        aria-label="Host metrics"
        className={cn(
          machinePane,
          "overflow-y-auto outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
        )}
      >
        <Cards data={data} />
      </div>
    </div>
  )
}

type Pick = (sample: ApiMachineSample) => number | null

function Cards({ data }: { data: MachineResponse }) {
  const span = { endMs: Date.parse(data.at), windowMs: WINDOW_MS }
  // An amount counts from zero and has an area. A trend has only its line.
  const amount = (pick: Pick, keep: "max" | "min", top = 0) => (
    <LineSpark
      {...sparkline(data.samples, pick, {
        ...span,
        buckets: HERO_POINTS,
        keep,
        zero: true,
        top,
      })}
    />
  )
  const trend = (pick: Pick, keep: "max" | "min") => (
    <LineSpark
      line={
        sparkline(data.samples, pick, { ...span, buckets: SMALL_POINTS, keep })
          .line
      }
    />
  )
  const peak = (pick: (s: ApiMachineSample) => number) =>
    Math.max(...data.samples.map(pick))
  const low = (pick: (s: ApiMachineSample) => number) =>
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
          // A load under 1 keeps one CPU free, so the line stays low.
          chart={amount((s) => s.load1, "max", 1)}
          note={
            has
              ? heroNote.cpu(
                  peak((s) => s.load1).toFixed(2),
                  data.cpu.load5.toFixed(2),
                  data.cpu.load15.toFixed(2)
                )
              : "No sample yet."
          }
        />
        <HeroCard
          name="memory"
          title="Memory"
          meta={`${formatBytes(data.memory.totalBytes)} in all`}
          value={formatBytes(data.memory.freeBytes)}
          unit="free"
          // The line keeps the lows: the note names the lowest value.
          chart={amount((s) => s.freeMemoryBytes, "min")}
          note={
            has
              ? heroNote.memory(
                  formatBytes(low((s) => s.freeMemoryBytes)),
                  formatBytes(data.memory.serviceBytes)
                )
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
            // The top of the chart is the limit.
            <BarSpark
              width={3}
              bars={sparkBars(data.samples, (s) => s.liveRuns, {
                ...span,
                buckets: HERO_BARS,
                top: data.runs.limit,
              })}
            />
          }
          note={
            has
              ? heroNote.runs(String(peak((s) => s.liveRuns)))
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
          chart={trend((s) => s.diskFreeBytes, "min")}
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
            data.postgres.up ? formatBytes(data.postgres.sizeBytes) : "No data"
          }
          chart={trend((s) => s.dbBytes, "max")}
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
            <BarSpark
              width={2}
              bars={sparkBars(data.samples, (s) => s.queuedRuns, {
                ...span,
                buckets: SMALL_BARS,
              })}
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
            <LineSpark
              line={uptimeLine(data.samples, {
                ...span,
                gapMs: GAP_MS,
                startedAtMs: Date.parse(data.uptime.startedAt),
              })}
            />
          }
        />
        {data.sandboxes && <SandboxesCard sandboxes={data.sandboxes} />}
      </div>
    </>
  )
}
