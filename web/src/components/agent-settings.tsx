// The cards of the Settings and the Store tabs of the agent page. Each card
// is as wide as the tab and as tall as its content. A card takes `pending`
// while a part of its data loads: the known parts show, and a skeleton holds
// the place of the rest.
import * as React from "react"
import {
  CheckIcon,
  HandIcon,
  KeyRoundIcon,
  PlugIcon,
  ShieldCheckIcon,
  WalletIcon,
  ZapIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import type {
  BudgetCard,
  PolicyRow,
  StoreRow,
  ToolServer,
  TriggerCard,
} from "@/api/agent-view"
import { Mono } from "@/components/page"
import { Meter, TriggerIcon } from "@/components/run/status"
import { Skeleton } from "@/components/ui/skeleton"

export function Panel({
  icon,
  title,
  aside,
  children,
  className,
  id,
}: {
  icon: React.ReactNode
  title: string
  aside?: React.ReactNode
  children: React.ReactNode
  className?: string
  id: string
}) {
  return (
    <section
      data-panel={id}
      aria-label={title}
      className={cn("overflow-hidden rounded-xl border bg-card", className)}
    >
      <header className="flex h-9 items-center gap-2 border-b bg-subtle px-3.5 text-xs font-medium">
        <span className="text-muted-foreground [&_svg]:size-3.5">{icon}</span>
        {title}
        {aside && (
          <span className="ml-auto font-normal text-muted-foreground num">
            {aside}
          </span>
        )}
      </header>
      {children}
    </section>
  )
}

/** One line of text as a skeleton. It has the height of the line. */
function Line({ width, className }: { width: string; className?: string }) {
  return (
    <span className={cn("flex h-5 items-center", className)}>
      <Skeleton className={cn("h-3", width)} />
    </span>
  )
}

function RuleBadge({ rule }: { rule: "auto" | "ask" }) {
  return rule === "ask" ? (
    <span className="inline-flex h-5 items-center gap-1 rounded-full bg-attn-soft px-2 text-[0.6875rem] font-medium whitespace-nowrap text-attn">
      <HandIcon className="size-3" />
      Asks first
    </span>
  ) : (
    <span className="inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[0.6875rem] font-medium whitespace-nowrap text-muted-foreground">
      <CheckIcon className="size-3" />
      Runs alone
    </span>
  )
}

const emptyRow = "px-3.5 py-2 text-[0.8125rem] leading-5 text-muted-foreground"

/**
 * The triggers, the next run and the usual length of a run. While the
 * schedules load, `pending` holds the place of the values that need them.
 */
export function TriggerPanel({
  card,
  pending = false,
}: {
  card: TriggerCard
  pending?: boolean
}) {
  return (
    <Panel
      id="trigger"
      icon={<ZapIcon />}
      title="Trigger and schedule"
      aside={card.aside}
    >
      <div className="px-3.5 py-3 text-[0.8125rem] leading-5">
        {card.triggers.length === 0 && (
          <p className="text-muted-foreground">
            The agent has no trigger, so no run starts.
          </p>
        )}
        <ul className="grid gap-2.5">
          {card.triggers.map((trigger) => (
            <li key={trigger.key} data-trigger={trigger.kind}>
              <div className="flex items-center gap-1.5 font-medium">
                <TriggerIcon kind={trigger.kind} />
                {/* The words of a cron line come with the schedules. */}
                {pending && trigger.kind === "schedule" ? (
                  <Line width="w-40" />
                ) : (
                  trigger.label
                )}
              </div>
              <p className="mt-1 text-muted-foreground">{trigger.detail}</p>
            </li>
          ))}
        </ul>
        <dl className="mt-2.5 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-y-1 border-t pt-2.5 text-muted-foreground">
          <dt>Next run</dt>
          <dd data-value="next" className="text-foreground">
            {pending ? (
              <Line width="w-44" />
            ) : (
              <>
                {card.next}{" "}
                {card.nextSub && (
                  <span className="text-muted-foreground num">
                    · {card.nextSub}
                  </span>
                )}
              </>
            )}
          </dd>
          <dt>Typical run</dt>
          <dd data-value="typical" className="text-foreground num">
            {pending ? <Line width="w-24" /> : card.typical}
          </dd>
        </dl>
      </div>
    </Panel>
  )
}

export function PolicyPanel({ rows }: { rows: PolicyRow[] }) {
  const asks = rows.filter((row) => row.rule === "ask").length
  return (
    <Panel
      id="policy"
      icon={<ShieldCheckIcon />}
      title="Approval policy"
      aside={
        rows.length === 0
          ? "no tools"
          : asks === 0
            ? "never asks"
            : `${asks} of ${rows.length} tools ask`
      }
    >
      {rows.length === 0 && (
        <p className={emptyRow}>The agent has no tools, so it never asks.</p>
      )}
      <ul className="divide-y text-[0.8125rem] leading-5">
        {rows.map((row) => (
          <li
            key={row.tool}
            data-tool={row.tool}
            data-rule={row.rule}
            className="flex items-center gap-3 px-3.5 py-1.5"
          >
            <span className="min-w-0 flex-1 truncate">
              <Mono>{row.tool}</Mono>
              <span className="ml-2.5 text-xs text-muted-foreground">
                {row.effect}
                {row.description && ` · ${row.description}`}
              </span>
            </span>
            <RuleBadge rule={row.rule} />
          </li>
        ))}
      </ul>
      {asks > 0 && (
        <p className="border-t px-3.5 py-2 text-xs leading-5 text-muted-foreground">
          A run that asks can wait for hours. It keeps its state and uses no
          tokens while it waits.
        </p>
      )}
    </Panel>
  )
}

/**
 * The model, the pool and the budget. While the usage loads, `pending` holds
 * the place of the used amount and of its bar.
 */
export function BudgetPanel({
  card,
  pending = false,
}: {
  card: BudgetCard
  pending?: boolean
}) {
  return (
    <Panel
      id="budget"
      icon={<WalletIcon />}
      title="Model and budget"
      aside={card.aside}
    >
      <div className="px-3.5 py-3 text-[0.8125rem] leading-5">
        <div className="font-medium">{card.title}</div>
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 text-muted-foreground">
          <span data-value="used" className="num">
            {pending ? <Line width="w-40" /> : card.used || "No usage data yet"}
          </span>
          <span className="num">budget: {card.limit}</span>
        </div>
        {pending ? (
          <Skeleton className="mt-1.5 h-1.5 w-full rounded-full" />
        ) : (
          <Meter
            value={card.percent}
            label={`${card.title} budget`}
            className="mt-1.5"
          />
        )}
        <p className="mt-2.5 border-t pt-2.5 text-xs leading-5 text-muted-foreground">
          At the budget:{" "}
          {card.atBudget.charAt(0).toLowerCase() + card.atBudget.slice(1)} A run
          ends after {card.maxTurns} {card.maxTurns === 1 ? "turn" : "turns"} of
          the model.
        </p>
      </div>
    </Panel>
  )
}

export function ToolsPanel({ servers }: { servers: ToolServer[] }) {
  return (
    <Panel
      id="tools"
      icon={<PlugIcon />}
      title="Tools and MCP servers"
      aside={`${servers.length} ${servers.length === 1 ? "server" : "servers"}`}
    >
      {servers.length === 0 && (
        <p className={emptyRow}>The agent has no tools.</p>
      )}
      <ul className="divide-y text-[0.8125rem] leading-5">
        {servers.map((server) => (
          <li
            key={server.name}
            data-server={server.name}
            className="flex items-center gap-3 px-3.5 py-1.5"
          >
            <span className="size-1.5 shrink-0 rounded-full bg-foreground/40" />
            <Mono>{server.name}</Mono>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {server.note}
            </span>
            <span className="text-xs whitespace-nowrap text-muted-foreground num">
              {server.tools} {server.tools === 1 ? "tool" : "tools"}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

/**
 * The Settings tab before the agent is known: the four cards with their
 * heads, and lines in place of their content.
 */
export function SettingsSkeleton() {
  const rows = (count: number, width: string) =>
    Array.from({ length: count }, (_, row) => (
      <li key={row} className="flex items-center gap-3 px-3.5 py-1.5">
        <Line width={width} />
        <Skeleton className="ml-auto h-5 w-20 rounded-full" />
      </li>
    ))
  return (
    <div data-slot="settings-skeleton" aria-busy className="grid gap-3">
      <Panel id="trigger" icon={<ZapIcon />} title="Trigger and schedule">
        <div className="px-3.5 py-3 text-[0.8125rem] leading-5">
          <Line width="w-32" />
          <Line width="w-72 max-w-full" className="mt-1" />
          <div className="mt-2.5 grid gap-y-1 border-t pt-2.5">
            <Line width="w-56" />
            <Line width="w-40" />
          </div>
        </div>
      </Panel>
      <Panel id="policy" icon={<ShieldCheckIcon />} title="Approval policy">
        <ul className="divide-y">{rows(3, "w-56")}</ul>
      </Panel>
      <Panel id="budget" icon={<WalletIcon />} title="Model and budget">
        <div className="px-3.5 py-3 text-[0.8125rem] leading-5">
          <Line width="w-64 max-w-full" />
          <div className="mt-2.5 flex justify-between">
            <Line width="w-40" />
            <Line width="w-32" />
          </div>
          <Skeleton className="mt-1.5 h-1.5 w-full rounded-full" />
          <div className="mt-2.5 border-t pt-2.5">
            <Line width="w-80 max-w-full" />
          </div>
        </div>
      </Panel>
      <Panel id="tools" icon={<PlugIcon />} title="Tools and MCP servers">
        <ul className="divide-y">
          {[0, 1].map((row) => (
            <li key={row} className="flex items-center gap-3 px-3.5 py-1.5">
              <Line width="w-64 max-w-full" />
              <Line width="w-12" className="ml-auto" />
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  )
}

/* ------------------------------------------------------------------
   The Store tab: the keys of the agent. Read only.
------------------------------------------------------------------ */

const storeGrid =
  "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5.5rem] items-center gap-x-4 px-3.5 py-1.5"

function StoreFrame({
  aside,
  children,
}: {
  aside?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <>
      <Panel
        id="store"
        icon={<KeyRoundIcon />}
        title="Key-value store"
        aside={aside}
      >
        <div
          className={cn(storeGrid, "border-b text-xs text-muted-foreground")}
        >
          <span>Key</span>
          <span>Value</span>
          <span className="text-right">Updated</span>
        </div>
        {children}
      </Panel>
      <p className="mt-3 text-xs leading-5 text-muted-foreground">
        The agent reads and writes these keys with{" "}
        <span className="font-mono">kv.get</span> and{" "}
        <span className="font-mono">kv.set</span>. The values stay between runs.
      </p>
    </>
  )
}

export function StorePanel({ rows }: { rows: StoreRow[] }) {
  return (
    <StoreFrame aside={`${rows.length} ${rows.length === 1 ? "key" : "keys"}`}>
      {rows.length === 0 && (
        <p data-slot="store-empty" className={emptyRow}>
          The store has no key yet.
        </p>
      )}
      <ul className="divide-y text-[0.8125rem] leading-5">
        {rows.map((row) => (
          <li key={row.key} data-key={row.key} className={storeGrid}>
            <span className="truncate font-mono text-xs text-foreground">
              {row.key}
            </span>
            <span className="truncate font-mono text-xs text-muted-foreground">
              {row.value}
            </span>
            <span className="text-right text-xs whitespace-nowrap text-muted-foreground num">
              {row.updated}
            </span>
          </li>
        ))}
      </ul>
    </StoreFrame>
  )
}

export function StoreSkeleton() {
  return (
    <div data-slot="store-skeleton" aria-busy>
      <StoreFrame aside={<Skeleton className="h-3 w-10" />}>
        <ul className="divide-y">
          {/* A row of the store is one line of small text, 16 px tall. */}
          {["w-28", "w-36", "w-20"].map((width) => (
            <li key={width} className={storeGrid}>
              <Line width={width} className="h-4" />
              <Line width="w-2/3" className="h-4" />
              <Line width="w-12" className="h-4 justify-end" />
            </li>
          ))}
        </ul>
      </StoreFrame>
    </div>
  )
}
