import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  GitPullRequestIcon,
} from "lucide-react"

import { formatBytes } from "@/api/machine-view"
import { panelMotion } from "@/components/ai/panel-motion"
import { Counts } from "@/components/review/parts"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { cn } from "@/lib/utils"

import type {
  ApiNetworkLevel,
  ApiRun,
  ApiRunWorkspace,
} from "@platform/http/api-types"
import type * as React from "react"

import type { ChatPullRequest } from "@/api/transcript"

/* ------------------------------------------------------------------
   The sandbox chip
------------------------------------------------------------------ */

type Sandbox =
  | { kind: "starting" | "running" | "stopped" }
  | { kind: "kept"; keepUntil: string | null }
  | { kind: "removed"; reason: "keep_time" | "disk" | "follow_up" | null }

/**
 * The state of the sandbox of a run (interactive session spec 5.7). A live
 * run reads its `sandbox` events. After the end, the run writes no more
 * events, so the workspace row of the run gives the state.
 */
export function sandboxOf(
  run: ApiRun,
  container: "starting" | "running" | "stopped" | null,
  live: boolean,
): Sandbox | null {
  const workspace = run.workspace
  if (live) {
    const state = container ?? workspace?.container ?? null
    return state === null ? null : { kind: state }
  }
  if (workspace === null) return null
  if (workspace.state === "removed") {
    return { kind: "removed", reason: workspace.removedReason }
  }
  // An ended run keeps its row live for a moment, until the end keeps it.
  return { kind: "kept", keepUntil: workspace.keepUntil }
}

/** "6d", "18h" or "40m" until the time: no space, as every time of the UI. */
function leftLabel(iso: string, now: number): string {
  const ms = Math.max(0, Date.parse(iso) - now)
  if (ms >= 86_400_000) return `${Math.floor(ms / 86_400_000)}d`
  if (ms >= 3_600_000) return `${Math.floor(ms / 3_600_000)}h`
  return `${Math.max(1, Math.floor(ms / 60_000))}m`
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]
const pad = (n: number) => String(n).padStart(2, "0")

/** "Dec 12, 13:05", in local time. */
function dayTime(iso: string): string {
  const d = new Date(iso)
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const REMOVED: Record<
  "keep_time" | "disk" | "follow_up" | "none",
  { chip: string; detail: string }
> = {
  keep_time: {
    chip: "Removed",
    detail: "The keep time ended, so the service removed the workspace.",
  },
  disk: {
    chip: "Removed",
    detail: "The disk was low, so the service removed the oldest workspace.",
  },
  follow_up: {
    chip: "Moved",
    detail: "A follow-up goes on in a copy of this workspace.",
  },
  none: { chip: "Removed", detail: "The workspace is gone." },
}

function chipText(sandbox: Sandbox, now: number): string {
  switch (sandbox.kind) {
    case "starting":
      return "Starting"
    case "running":
      return "Live"
    case "stopped":
      return "Paused"
    case "kept":
      // The sweeper removes it a little after the keep time ends.
      return sandbox.keepUntil === null || Date.parse(sandbox.keepUntil) <= now
        ? "Kept"
        : `Kept ${leftLabel(sandbox.keepUntil, now)}`
    case "removed":
      return REMOVED[sandbox.reason ?? "none"].chip
  }
}

function containerText(sandbox: Sandbox): string {
  switch (sandbox.kind) {
    case "starting":
      return "Starting"
    case "running":
      return "Running"
    case "stopped":
      return "Paused, uses no memory. It starts again when the run goes on."
    case "kept":
    case "removed":
      return "Removed at the end of the run"
  }
}

function noteText(sandbox: Sandbox, followUp: boolean): string {
  if (sandbox.kind === "removed") {
    return REMOVED[sandbox.reason ?? "none"].detail
  }
  if (sandbox.kind === "kept" || sandbox.kind === "stopped") {
    return followUp
      ? "A message starts a follow-up in a copy of the workspace. It resumes the session."
      : "The files stay as the run left them."
  }
  return "The container of this run, with its workspace."
}

/** "1.9 GiB peak of 2.0 GiB", or "1.9 GiB peak" with no known limit. */
function peakText(memory: NonNullable<ApiRunWorkspace["memory"]>): string {
  if (memory.peakBytes === null) {
    return memory.limitBytes === null
      ? "Not measured"
      : `Peak not measured, limit ${formatBytes(memory.limitBytes)}`
  }
  const peak = `${formatBytes(memory.peakBytes)} peak`
  return memory.limitBytes === null
    ? peak
    : `${peak} of ${formatBytes(memory.limitBytes)}`
}

/**
 * AI Elements: a chip on Popover. It says if the container runs, and how
 * long the workspace stays.
 */
export function SandboxChip({
  sandbox,
  now,
  followUp,
  repository = null,
  network = null,
  memory = null,
}: {
  sandbox: Sandbox
  now: number
  /** True when a message here starts a follow-up. */
  followUp: boolean
  /** "owner/name" of the run. Null for a row from before its record. */
  repository?: string | null
  /** The network level of the last start of the sandbox (M4 6.15). */
  network?: ApiNetworkLevel | null
  /** The memory record of the sandbox, from the stops and the end of the run. */
  memory?: ApiRunWorkspace["memory"]
}) {
  const gone = sandbox.kind === "removed"
  return (
    <Popover>
      <PopoverTrigger
        data-slot="sandbox-chip"
        data-sandbox={sandbox.kind}
        render={
          <Button
            variant="outline"
            size="xs"
            className="gap-1.5 font-normal num @max-xs/header:size-6"
          />
        }
      >
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            sandbox.kind === "running" && "bg-live-dot",
            sandbox.kind === "starting" && "animate-pulse bg-attn-dot",
            (sandbox.kind === "stopped" || sandbox.kind === "kept") &&
              "bg-muted-foreground/50",
            gone && "border border-muted-foreground/50",
          )}
        />
        {/* The chip says the state alone. A screen reader hears what it is.
            A narrow run header keeps the dot alone, as it does the icon of
            the result link, so the title and the facts keep their room. */}
        <span className="sr-only">Sandbox: </span>
        <span className="@max-xs/header:sr-only">{chipText(sandbox, now)}</span>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <PopoverHeader>
          <PopoverTitle>Sandbox</PopoverTitle>
          <PopoverDescription className="text-xs">
            The container and the workspace of this run.
          </PopoverDescription>
        </PopoverHeader>
        <div className="flex flex-col gap-2 text-xs leading-5">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {repository !== null && (
              <>
                <dt className="text-muted-foreground">Repository</dt>
                <dd
                  className="flex min-w-0 items-center gap-1.5"
                  data-slot="run-repository"
                >
                  <span className="truncate font-mono">{repository}</span>
                  {network !== null && (
                    <span className="shrink-0 rounded-sm bg-muted px-1 text-[0.6875rem] leading-4 text-muted-foreground">
                      {network} network
                    </span>
                  )}
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">Container</dt>
            <dd>{containerText(sandbox)}</dd>
            <dt className="text-muted-foreground">Workspace</dt>
            <dd>
              {gone ? "Removed" : <span className="font-mono">/work/repo</span>}
            </dd>
            {memory !== null && (
              <>
                <dt className="text-muted-foreground">Memory</dt>
                <dd className="num" data-slot="sandbox-memory">
                  {peakText(memory)}
                  {memory.kills > 0 && (
                    <span className="block text-destructive">
                      {memory.kills === 1
                        ? "1 process killed for memory"
                        : `${memory.kills} processes killed for memory`}
                    </span>
                  )}
                </dd>
              </>
            )}
            {sandbox.kind === "kept" && sandbox.keepUntil !== null && (
              <>
                <dt className="text-muted-foreground">Kept until</dt>
                <dd className="num">
                  {dayTime(sandbox.keepUntil)}
                  {Date.parse(sandbox.keepUntil) > now &&
                    ` (${leftLabel(sandbox.keepUntil, now)})`}
                </dd>
              </>
            )}
          </dl>
          <p className="text-muted-foreground">{noteText(sandbox, followUp)}</p>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/* ------------------------------------------------------------------
   The pull request card
------------------------------------------------------------------ */

function updatedWords(pr: ChatPullRequest): string | null {
  const runs = pr.updatedIn.map((link) => `#${link.number}`)
  if (runs.length === 0) return null
  const last = runs.pop()
  return runs.length === 0
    ? `Updated by run ${last}`
    : `Updated by runs ${runs.join(", ")} and ${last}`
}

/** The size of the change of a pull request, with its file list. */
export type PrChange = {
  files: number
  added: number
  removed: number
  /** The file list, shown when the reader opens it. */
  list: React.ReactNode
}

/**
 * The pull request of the chat. A follow-up adds a commit to it, so the card
 * stays after the run that opened it and names the runs that updated it.
 */
export function PrCard({
  pr,
  change = null,
}: {
  pr: ChatPullRequest
  change?: PrChange | null
}) {
  const updated = updatedWords(pr)
  return (
    <Collapsible
      render={
        <section
          data-slot="pr-card"
          className="w-full overflow-hidden rounded-xl border bg-card"
        />
      }
    >
      <div className="flex items-center gap-3 px-3.5 py-3">
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-pass/12 text-pass"
        >
          <GitPullRequestIcon className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm leading-5 font-medium">
            {pr.title ?? `Pull request #${pr.number}`}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-0.5 text-xs leading-5 text-muted-foreground">
            <span className="num">#{pr.number}</span>
            {pr.branch !== null && (
              <code className="min-w-0 truncate font-mono text-foreground">
                {pr.branch}
              </code>
            )}
            {change !== null && (
              <Counts added={change.added} removed={change.removed} />
            )}
            {change !== null && (
              <CollapsibleTrigger
                render={
                  // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
                  <button
                    type="button"
                    data-slot="pr-files-toggle"
                    className="group/files -mx-1 inline-flex items-center gap-1 rounded-sm px-1 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                  />
                }
              >
                <span className="num">
                  {change.files === 1 ? "1 file" : `${change.files} files`}
                </span>
                <ChevronRightIcon
                  aria-hidden
                  className="size-3 transition-transform duration-200 group-data-[panel-open]/files:rotate-90"
                />
              </CollapsibleTrigger>
            )}
            {updated !== null && <span className="num">{updated}</span>}
          </span>
        </span>
        {/* Not a Button: Base UI would give the link the role of a button. */}
        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          className={cn(
            buttonVariants({ variant: "outline", size: "sm" }),
            "shrink-0",
          )}
        >
          Open
          <ArrowUpRightIcon aria-hidden />
          <span className="sr-only">
            pull request #{pr.number}, opens in a new tab
          </span>
        </a>
      </div>
      {change !== null && (
        <CollapsibleContent className={panelMotion}>
          <div className="border-t px-3.5 py-2">{change.list}</div>
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}
