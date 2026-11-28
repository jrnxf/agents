import * as React from "react"
import { useNavigate } from "@tanstack/react-router"
import {
  CheckIcon,
  ChevronDownIcon,
  FileCode2Icon,
  HandIcon,
  KeyRoundIcon,
  PlugIcon,
  ShieldCheckIcon,
  WalletIcon,
  ZapIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { useSuspenseAgent, useSuspenseAgentRuns } from "@/api/queries"
import { toViewAgent, toViewRun, type Agent, type Run } from "@/api/view"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { AgentSource, SourceSkeleton } from "@/components/agent-source"
import { Mono, PageHeader } from "@/components/page"
import { Meter, TriggerIcon } from "@/components/run/status"
import { RunsArea } from "./runs-area"

/* ------------------------------------------------------------------
   One agent
------------------------------------------------------------------ */

function Panel({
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
  id?: string
}) {
  return (
    <section
      data-panel={id}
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

/** Trigger, approval policy, model auth and tools. Full-width cards. */
export function SettingsPanels({
  agent,
  className,
}: {
  agent: Agent
  className?: string
}) {
  const asks = agent.policy.filter((p) => p.rule === "ask").length
  return (
    <div className={cn("grid gap-3", className)}>
      <Panel
        id="trigger"
        icon={<ZapIcon />}
        title="Trigger and schedule"
        aside={agent.trigger.kind}
      >
        <div className="px-3.5 py-3 text-[0.8125rem] leading-5">
          <div className="flex items-center gap-1.5 font-medium">
            <TriggerIcon kind={agent.trigger.kind} />
            {agent.trigger.label}
          </div>
          <p className="mt-1 text-muted-foreground">{agent.trigger.detail}</p>
          <dl className="mt-2.5 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-y-1 border-t pt-2.5 text-muted-foreground">
            <dt>Next run</dt>
            <dd className="text-foreground">
              {agent.next}{" "}
              <span className="text-muted-foreground num">
                {agent.nextSub && `· ${agent.nextSub}`}
              </span>
            </dd>
            <dt>Typical run</dt>
            <dd className="text-foreground num">{agent.avgDur}</dd>
          </dl>
        </div>
      </Panel>

      <Panel
        id="policy"
        icon={<ShieldCheckIcon />}
        title="Approval policy"
        aside={
          asks === 0
            ? "never asks"
            : `${asks} of ${agent.policy.length} tools ask`
        }
      >
        <ul className="divide-y text-[0.8125rem] leading-5">
          {agent.policy.map((p) => (
            <li key={p.tool} className="flex items-center gap-3 px-3.5 py-1.5">
              <span className="min-w-0 flex-1 truncate">
                <Mono>{p.tool}</Mono>
                <span className="ml-2.5 text-xs text-muted-foreground">
                  {p.note}
                </span>
              </span>
              <RuleBadge rule={p.rule} />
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

      <Panel
        id="auth"
        icon={<WalletIcon />}
        title="Model and budget"
        aside={agent.pool === "plan" ? "plan limits" : "API credits"}
      >
        <div className="px-3.5 py-3 text-[0.8125rem] leading-5">
          <div className="font-medium">
            {agent.model} on{" "}
            {agent.pool === "plan"
              ? "Claude Max plan limits"
              : "monthly API credits"}
          </div>
          <div className="mt-2.5 flex items-center justify-between text-muted-foreground">
            <span>{agent.used}</span>
            <span className="num">budget: {agent.budget}</span>
          </div>
          <Meter value={agent.usedPct} className="mt-1.5" />
          <p className="mt-2.5 border-t pt-2.5 text-xs leading-5 text-muted-foreground">
            At the budget:{" "}
            {agent.atLimit.charAt(0).toLowerCase() + agent.atLimit.slice(1)}
          </p>
        </div>
      </Panel>

      <Panel
        id="tools"
        icon={<PlugIcon />}
        title="Tools and MCP servers"
        aside={`${agent.mcp.length} servers`}
      >
        <ul className="divide-y text-[0.8125rem] leading-5">
          {agent.mcp.map((m) => (
            <li key={m.name} className="flex items-center gap-3 px-3.5 py-1.5">
              <span
                className="size-1.5 shrink-0 rounded-full bg-foreground/40"
                title="Connected"
              />
              <Mono>{m.name}</Mono>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {m.note}
              </span>
              <span className="text-xs text-muted-foreground num">
                {m.tools} {m.tools === 1 ? "tool" : "tools"}
              </span>
            </li>
          ))}
          <li className="flex items-center gap-3 px-3.5 py-1.5">
            <span className="size-1.5 shrink-0 rounded-full bg-foreground/40" />
            <Mono>built in</Mono>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              key-value store, fetch
            </span>
          </li>
        </ul>
      </Panel>
    </div>
  )
}

export function StorePanel({ agent }: { agent: Agent }) {
  return (
    <Panel
      id="store"
      icon={<KeyRoundIcon />}
      title="Key-value store"
      aside={`${agent.kv.length} keys`}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem] gap-x-4 border-b px-3.5 py-1.5 text-xs text-muted-foreground">
        <span>Key</span>
        <span>Value</span>
        <span className="text-right">Updated</span>
      </div>
      <ul className="divide-y text-[0.8125rem] leading-5">
        {agent.kv.map((k) => (
          <li
            key={k.key}
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem] items-center gap-x-4 px-3.5 py-1.5"
          >
            <span className="truncate font-mono text-xs text-foreground">
              {k.key}
            </span>
            <span className="truncate font-mono text-xs text-muted-foreground">
              {k.value}
            </span>
            <span className="text-right text-xs text-muted-foreground num">
              {k.updated}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

export function NotSetUp({ agent }: { agent: Agent }) {
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileCode2Icon />
        </EmptyMedia>
        <EmptyTitle>
          <span className="font-mono">{agent.id}</span> is not set up yet
        </EmptyTitle>
        <EmptyDescription>
          {agent.blurb}. Define it in{" "}
          <span className="font-mono text-foreground">{agent.file}</span>. It
          shows here after the next deploy.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <span className="text-xs text-muted-foreground">
          It is fourth in the build order.
        </span>
      </EmptyContent>
    </Empty>
  )
}

/** The agent page: a header, then three tabs. Runs is the feed. */
export function AgentScreen({ agentId }: { agentId: string }) {
  const navigate = useNavigate()
  const entry = useSuspenseAgent(agentId)
  const feed = useSuspenseAgentRuns(agentId)
  const [tab, setTab] = React.useState("runs")
  const agent = React.useMemo(() => toViewAgent(entry.data), [entry.data])
  const pages = feed.data.pages
  const runs = React.useMemo(
    () => pages.flatMap((page) => page.runs).map((r) => toViewRun(r)),
    [pages]
  )
  const open = (r: Run) =>
    void navigate({ to: "/runs/$runId", params: { runId: r.id } })
  // T18: retry belongs to the run view. Until then a retry opens the run.
  const retry = open
  const header = (
    <PageHeader
      title={<span className="font-mono text-sm">{agent.id}</span>}
      sub={agent.blurb}
    />
  )
  if (!agent.setup) {
    return (
      <div data-screen="agent" className="flex h-full min-h-0 flex-col">
        {header}
        <NotSetUp agent={agent} />
      </div>
    )
  }
  const trigger = "flex-none text-[0.8125rem]"
  return (
    <div
      data-screen="agent"
      data-layout="tabs"
      className="flex h-full min-h-0 flex-col"
    >
      {header}
      <Tabs
        value={tab}
        onValueChange={(v) => setTab(String(v))}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="shrink-0 px-6 pt-3">
          <TabsList>
            <TabsTrigger value="runs" className={trigger}>
              Runs
            </TabsTrigger>
            <TabsTrigger value="settings" className={trigger}>
              Settings
            </TabsTrigger>
            <TabsTrigger value="source" className={trigger}>
              Source
            </TabsTrigger>
            <TabsTrigger value="store" className={trigger}>
              Store
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="runs" className="min-h-0 px-6 pt-4 pb-5">
          <RunsArea
            agent={agent}
            runs={runs}
            onOpen={open}
            onRetry={retry}
            footer={
              feed.hasNextPage ? (
                <div className="relative z-10 flex justify-center pt-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={feed.isFetchingNextPage}
                    onClick={() => void feed.fetchNextPage()}
                  >
                    {feed.isFetchingNextPage ? (
                      <Spinner aria-hidden />
                    ) : (
                      <ChevronDownIcon aria-hidden />
                    )}
                    Load older runs
                  </Button>
                </div>
              ) : undefined
            }
          />
        </TabsContent>
        <TabsContent
          value="settings"
          data-slot="agent-scroll"
          className="min-h-0 overflow-y-auto px-6 pt-4 pb-8"
        >
          <SettingsPanels agent={agent} />
        </TabsContent>
        <TabsContent
          value="source"
          className="min-h-0 overflow-y-auto px-6 pt-4 pb-8"
        >
          <React.Suspense fallback={<SourceSkeleton />}>
            <AgentSource agentId={agent.id} />
          </React.Suspense>
        </TabsContent>
        <TabsContent
          value="store"
          className="min-h-0 overflow-y-auto px-6 pt-4 pb-8"
        >
          <StorePanel agent={agent} />
          <p className="mt-3 text-xs leading-5 text-muted-foreground">
            The agent reads and writes these keys with{" "}
            <span className="font-mono">kv.get</span> and{" "}
            <span className="font-mono">kv.set</span>. The values stay between
            runs.
          </p>
        </TabsContent>
      </Tabs>
    </div>
  )
}
