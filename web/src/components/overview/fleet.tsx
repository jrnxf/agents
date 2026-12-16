// The Fleet and Today sections of the Overview: each agent as a tile, and
// the numbers of this day.
import { Link } from "@tanstack/react-router"
import { PlusIcon } from "lucide-react"
import * as React from "react"

import { type AgentTile, type TodayStats } from "@/api/home-view"
import { Dot, cardLink, type DotKind } from "@/components/overview/parts"
import { SectionLabel } from "@/components/page"
import { remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

/** The label of a section starts on the text edge of the tiles. */
export const overviewLabel = "px-3"

/**
 * As many tiles in a row as the width takes, each at least 16rem, so the
 * Fleet fills the column. A tile keeps its own height.
 */
export const tileGrid =
  "grid grid-cols-[repeat(auto-fill,minmax(min(16rem,100%),1fr))] items-start gap-3"
export const tileBox =
  "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-y-1.5 px-3 pt-2.5 pb-3"

/**
 * Where the browser keeps the tiles of the last visit: true for an agent
 * that is set up. The skeleton of a first load draws the same tiles.
 */
export const FLEET_TILES = "overview-fleet-tiles"

/** The box of a tile of an agent that is not set up: its name, two lines, and the button. */
export const setupTileRows = "grid-rows-[1rem_2rem_1.625rem]"

const tileDot: Record<AgentTile["dot"], DotKind> = {
  live: "live",
  attn: "warn",
  pass: "pass",
  fail: "fail",
  none: "ring",
}

const barClass: Record<AgentTile["bars"][number], string> = {
  ok: "bg-pass-fill",
  fail: "bg-destructive",
  cancel: "border border-foreground/25",
  run: "bg-live-dot",
  wait: "bg-attn-dot",
  empty: "bg-track",
}

function Tile({ tile }: { tile: AgentTile }) {
  if (!tile.setup) {
    return (
      <Link
        to="/agents/$agentId"
        params={{ agentId: tile.id }}
        data-agent={tile.id}
        className={cn(cardLink, tileBox, setupTileRows, "bg-transparent")}
      >
        <span className="col-span-full truncate font-mono text-xs leading-4 font-medium text-muted-foreground">
          {tile.id}
        </span>
        <span className="col-span-full line-clamp-2 text-xs leading-4 text-muted-foreground">
          {tile.description}
        </span>
        {/* The whole tile is the link. This is its label, in the look of a button. */}
        <span className="col-span-full inline-flex h-6 items-center gap-1 self-end justify-self-start rounded-md border border-border-strong px-2 text-xs font-medium">
          <PlusIcon aria-hidden className="size-3 text-muted-foreground" />
          Set up
        </span>
      </Link>
    )
  }
  return (
    <Link
      to="/agents/$agentId"
      params={{ agentId: tile.id }}
      data-agent={tile.id}
      className={cn(cardLink, tileBox)}
    >
      <span className="truncate font-mono text-xs leading-4 font-medium">
        {tile.id}
      </span>
      <span className="pl-2 text-right text-xs leading-4 num">
        {tile.avgCost}
      </span>
      <span
        title={tile.stateNote || undefined}
        className="col-span-full flex h-4 items-center gap-1.5 overflow-hidden text-xs leading-4 whitespace-nowrap text-muted-foreground num"
      >
        <Dot kind={tileDot[tile.dot]} />
        <span className="truncate">{tile.state}</span>
      </span>
      {/* The bars stand on one line, also beside a tile with no run. */}
      <span className="col-span-full flex h-5 items-end">
        {tile.bars.length === 0 ? (
          <span className="text-xs leading-4 text-muted-foreground">
            No runs yet
          </span>
        ) : (
          <span
            role="img"
            aria-label={`Recent runs: ${tile.barsNote}`}
            title={tile.barsNote}
            className="flex h-5 items-end gap-0.75"
          >
            {tile.bars.map((bar, i) => (
              <span
                key={i}
                className={cn("h-5 w-2 rounded-xs", barClass[bar])}
              />
            ))}
          </span>
        )}
      </span>
    </Link>
  )
}

export function Fleet({ tiles }: { tiles: AgentTile[] }) {
  const shape = tiles.map((tile) => tile.setup)
  React.useEffect(() => {
    remember(FLEET_TILES, shape)
  })
  return (
    <section data-section="fleet" className="min-w-0">
      <SectionLabel className={overviewLabel}>
        Fleet <span className="font-normal num">{tiles.length}</span>
      </SectionLabel>
      <div className={cn(tileGrid, "mt-1")}>
        {tiles.map((tile) => (
          <Tile key={tile.id} tile={tile} />
        ))}
      </div>
    </section>
  )
}

/** Four numbers of a day. Each one has a small label over it. */
export const statList = "mt-1 flex flex-wrap gap-x-7 gap-y-3"
export const statLabel = "text-xs leading-4 text-muted-foreground"
export const statValue = "mt-0.5 text-base leading-6 font-medium num"

export function Today({ stats }: { stats: TodayStats }) {
  const items: { label: string; value: string; fail?: boolean }[] = [
    { label: "Runs", value: stats.runs },
    { label: "Total cost", value: stats.cost },
    { label: "Failed", value: String(stats.failed), fail: stats.failed > 0 },
    { label: "Next scheduled", value: stats.next },
  ]
  return (
    <section data-section="today" className="min-w-0">
      <SectionLabel className={overviewLabel}>Today</SectionLabel>
      <dl className={cn(statList, overviewLabel)}>
        {items.map((item) => (
          <div key={item.label}>
            <dt className={statLabel}>{item.label}</dt>
            <dd className={cn(statValue, item.fail && "text-destructive")}>
              {item.value}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
