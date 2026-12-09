import {
  BoxIcon,
  CheckIcon,
  CircleDollarSignIcon,
  CpuIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitPullRequestIcon,
  GlobeLockIcon,
  HandIcon,
  HardDriveIcon,
  HourglassIcon,
  KeyRoundIcon,
  MemoryStickIcon,
  PackageIcon,
  PlugIcon,
  ShieldCheckIcon,
  TimerIcon,
  WalletIcon,
  ZapIcon,
} from "lucide-react"
// The cards of the Settings and the Store tabs of the agent page. Each card
// is as wide as the tab and as tall as its content. A card takes `pending`
// while a part of its data loads: the known parts show, and a skeleton holds
// the place of the rest.
import * as React from "react"

import { Meter } from "@/components/chat/meter"
import { Mono } from "@/components/page"
import { TriggerIcon } from "@/components/run/status"
import { StoreRows, storeGrid } from "@/components/store-editor"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

import type {
  BudgetCard,
  PolicyRow,
  StoreRow,
  ToolServer,
  TriggerCard,
  WorkspaceCard,
  WorkspaceLimit,
} from "@/api/agent-view"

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

/* ------------------------------------------------------------------
   The Workspace card (M4 8, E3): where the work goes, what the sandbox can
   reach and what is installed in it, and its limits.
------------------------------------------------------------------ */

// The icon, its label, the value. A narrow card puts the value under its
// label, so a long name has the width of the card.
const workspaceRows =
  "grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-x-2.5 gap-y-2 px-3.5 py-3 text-[0.8125rem] leading-5 @md/workspace:grid-cols-[1rem_6.5rem_minmax(0,1fr)]"

function WorkspaceRow({
  icon,
  label,
  name,
  children,
}: {
  icon: React.ReactNode
  label: string
  name: string
  children: React.ReactNode
}) {
  return (
    <>
      <span className="flex h-5 items-center text-muted-foreground [&_svg]:size-3.5">
        {icon}
      </span>
      <dt className="text-muted-foreground">{label}</dt>
      <dd
        data-value={name}
        className="col-start-2 -mt-1.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 @md/workspace:col-start-3 @md/workspace:mt-0"
      >
        {children}
      </dd>
    </>
  )
}

/** A name that the agent types: a host or a program. */
function NameChip({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex h-5 max-w-full items-center rounded-full border px-2 font-mono text-[0.6875rem]">
      <span className="truncate">{children}</span>
    </span>
  )
}

/** Up to this many names show as chips. Above it, the row shows the count. */
const INLINE_NAMES = 3

/**
 * The count of a long list, as dotted text. Hover, click, touch or keyboard
 * focus opens the plain list, which scrolls.
 */
function NameCount({
  items,
  noun,
  title,
  description,
}: {
  items: string[]
  noun: string
  title: string
  description: string
}) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={100}
        closeDelay={150}
        className="cursor-default rounded-sm underline decoration-muted-foreground/60 decoration-dotted underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="num">{items.length}</span> {noun}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
        <PopoverHeader>
          <PopoverTitle>{title}</PopoverTitle>
          <PopoverDescription className="text-xs">
            {description}
          </PopoverDescription>
        </PopoverHeader>
        {/* The border sits outside the fade, so only the rows fade. */}
        <div className="overflow-hidden rounded-md border">
          <ul
            // A list that scrolls must take the keyboard focus.
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll region
            tabIndex={0}
            aria-label={title}
            className="max-h-56 scroll-fade-y scrollbar-thin divide-y overflow-y-auto overscroll-contain font-mono text-xs leading-5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
          >
            {items.map((item) => (
              <li key={item} className="truncate px-2.5 py-1">
                {item}
              </li>
            ))}
          </ul>
        </div>
      </PopoverContent>
    </Popover>
  )
}

const hostList = {
  title: "Added hosts",
  description:
    "At level limited, the sandbox can also open HTTPS to these hosts.",
}

// What each cap allows, as the Network row says it (M4 6.15).
const capWords = {
  none: "Closed: no outbound connection",
  limited: "Up to limited: package registries and GitHub downloads",
  full: "Up to full: any public host, if the repository allows it",
} as const
const toolList = {
  title: "Installed tools",
  description: "The agent can run these tools in the sandbox.",
}

function WorkspaceLimitTile({ limit }: { limit: WorkspaceLimit }) {
  const icon = {
    memory: <MemoryStickIcon />,
    cpus: <CpuIcon />,
    disk: <HardDriveIcon />,
    command: <TimerIcon />,
    run: <HourglassIcon />,
    spend: <CircleDollarSignIcon />,
  }[limit.key]
  return (
    <div
      data-limit={limit.key}
      // Six tiles: three and three when the card is narrow, one row when it
      // is wide. A narrow tile drops its icon and gives its room to the
      // label, so no label is cut.
      className="col-span-2 flex items-center gap-2 bg-card py-2.5 pr-1.5 pl-3.5 @md/workspace:gap-2.5 @md/workspace:pr-3.5 @2xl/workspace:col-span-1 @2xl/workspace:gap-2 @2xl/workspace:pr-2 @2xl/workspace:pl-3"
    >
      <span className="hidden text-muted-foreground @md/workspace:inline [&_svg]:size-4">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.8125rem] leading-5 font-medium num">
          {limit.value}
        </span>
        <span className="block truncate text-xs leading-4 text-muted-foreground">
          {limit.label}
        </span>
      </span>
    </div>
  )
}

/** The Installed tools row of the Workspace card, once the list is here. */
export function InstalledTools({ tools }: { tools: string[] | null }) {
  if (tools === null) {
    return (
      <span className="text-muted-foreground">
        Not known: the service could not read the tool list of the sandbox
        image.
      </span>
    )
  }
  if (tools.length === 0) {
    return <span className="text-muted-foreground">None</span>
  }
  if (tools.length <= INLINE_NAMES) {
    return tools.map((tool) => <NameChip key={tool}>{tool}</NameChip>)
  }
  return <NameCount {...toolList} items={tools} noun="tools" />
}

/** The Installed tools row while the service reads the image. */
export function InstalledToolsSkeleton() {
  return (
    <span aria-hidden className="flex h-5 items-center gap-1.5">
      <Skeleton className="h-5 w-10 rounded-full" />
      <Skeleton className="h-5 w-14 rounded-full" />
      <Skeleton className="h-5 w-12 rounded-full" />
    </span>
  )
}

export function WorkspacePanel({
  card,
  tools,
}: {
  card: WorkspaceCard
  /** The Installed tools row: `InstalledTools`, or its Suspense boundary. */
  tools: React.ReactNode
}) {
  const { hosts } = card
  // Under a cap of full, a run at limited still gets the added hosts.
  const joiner = card.maxNetwork === "full" ? "At limited, also" : "and"
  return (
    <Panel
      id="workspace"
      icon={<BoxIcon />}
      title="Workspace"
      className="@container/workspace"
    >
      <dl className={workspaceRows}>
        <WorkspaceRow
          icon={<FolderGit2Icon />}
          label="Repository"
          name="repository"
        >
          {card.repository === null ? (
            <span>Picked at each start</span>
          ) : (
            <span className="min-w-0 font-mono font-medium wrap-anywhere">
              {card.repository}
            </span>
          )}
        </WorkspaceRow>
        <WorkspaceRow icon={<GitBranchIcon />} label="Branch" name="branch">
          <span className="min-w-0 font-mono wrap-anywhere">{card.branch}</span>
          {card.pullRequest !== null && (
            <>
              {/* The spacer pushes the PR part right. When the row wraps,
                  the spacer stays on the first line, so the PR part starts
                  at the left of the value column. */}
              <span aria-hidden className="w-6 grow" />
              <span className="flex items-center gap-2 whitespace-nowrap text-muted-foreground">
                <GitPullRequestIcon className="size-3.5" />
                One PR per run
                <RuleBadge rule={card.pullRequest} />
              </span>
              {card.pullRequestCleared.length > 0 && (
                <span className="basis-full text-right wrap-anywhere text-muted-foreground">
                  except ticket runs on{" "}
                  <span className="font-mono">
                    {card.pullRequestCleared.join(", ")}
                  </span>
                </span>
              )}
            </>
          )}
        </WorkspaceRow>
      </dl>
      <dl className={cn(workspaceRows, "border-t")}>
        <WorkspaceRow icon={<GlobeLockIcon />} label="Network" name="network">
          <span className="mr-0.5">
            {capWords[card.maxNetwork]}
            {card.maxNetwork === "full" && hosts.length > 0 ? "." : ""}
          </span>
          {/* The added hosts apply to each run at limited, also under a
              cap of full. */}
          {card.maxNetwork === "none" ||
          hosts.length === 0 ? null : hosts.length <= INLINE_NAMES ? (
            <>
              <span className="mr-0.5 text-muted-foreground">{joiner}</span>
              {hosts.map((host) => (
                <NameChip key={host}>{host}</NameChip>
              ))}
            </>
          ) : (
            // The count sits in the text run, so the gap after "and" is one
            // word space.
            <span className="text-muted-foreground">
              {joiner} <NameCount {...hostList} items={hosts} noun="hosts" />
            </span>
          )}
        </WorkspaceRow>
        <WorkspaceRow
          icon={<PackageIcon />}
          label="Installed tools"
          name="tools"
        >
          {tools}
        </WorkspaceRow>
      </dl>
      <div className="grid grid-cols-6 gap-px border-t bg-border">
        {card.limits.map((limit) => (
          <WorkspaceLimitTile key={limit.key} limit={limit} />
        ))}
      </div>
      <p className="border-t px-3.5 py-2 text-xs leading-5 text-muted-foreground">
        A failed or cancelled run keeps its workspace for{" "}
        <span className="text-foreground num">{card.keep}</span>. A failed run
        can retry from the failed step in it. A run that reaches its spend cap
        fails.
        {card.pool === "plan" &&
          " The value is plan usage at API prices, not a charge."}
      </p>
    </Panel>
  )
}

// The lines of one skeleton card, each with a pill at its end.
function skeletonRows(count: number, width: string) {
  return Array.from({ length: count }, (_, row) => (
    <li key={row} className="flex items-center gap-3 px-3.5 py-1.5">
      <Line width={width} />
      <Skeleton className="ml-auto h-5 w-20 rounded-full" />
    </li>
  ))
}

/**
 * The Settings tab before the agent is known: the four cards with their
 * heads, and lines in place of their content.
 */
export function SettingsSkeleton() {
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
        <ul className="divide-y">{skeletonRows(3, "w-56")}</ul>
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
   The Store tab: the keys of the agent. The rows and the editor are in
   ./store-editor.tsx.
------------------------------------------------------------------ */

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
          className={cn(
            storeGrid,
            "border-b text-xs leading-4 text-muted-foreground",
          )}
        >
          <span>Key</span>
          <span>Value</span>
          <span className="text-right">Updated</span>
          <span />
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

export function StorePanel({
  agentId,
  rows,
  initialKey,
  onKeyUsed,
}: {
  agentId: string
  rows: StoreRow[]
  initialKey?: string
  onKeyUsed?: () => void
}) {
  return (
    <StoreFrame aside={`${rows.length} ${rows.length === 1 ? "key" : "keys"}`}>
      <StoreRows
        agentId={agentId}
        rows={rows}
        initialKey={initialKey}
        onKeyUsed={onKeyUsed}
      />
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
              <span />
            </li>
          ))}
        </ul>
        {/* The place of the Add key row. */}
        <div className="flex items-center border-t px-3.5 py-1.5">
          <Line width="w-16" className="h-4" />
        </div>
      </StoreFrame>
    </div>
  )
}
