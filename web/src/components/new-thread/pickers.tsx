import { modelLabel } from "@jrnxf/agents/chat/client"
// The pickers in the foot of the new thread composer: the agent, the
// repository, the model and the effort. Each one is a small button that
// opens a menu. The agent and the repository menus search.
import {
  BotIcon,
  ChevronDownIcon,
  FolderGit2Icon,
  FolderXIcon,
  LockIcon,
  SparklesIcon,
} from "lucide-react"
import * as React from "react"

import { PromptInputButton } from "@/components/ai/prompt-input"
import {
  ListError,
  NetworkLine,
  type RepositoryPick,
} from "@/components/repository-field"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearch,
  ComboboxTrigger,
} from "@/components/ui/combobox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { WorkflowLine } from "@/components/workflow-line"
import { AUTO } from "@/lib/thread-defaults"
import { cn } from "@/lib/utils"

import type {
  ApiModelPick,
  ApiNetworkLevel,
  ApiRepository,
  Effort,
} from "@platform/http/api-types"

import type { RepositoryMode, StartAgent } from "@/api/new-thread-view"

export function Chevron() {
  return <ChevronDownIcon aria-hidden className="size-3.5 opacity-60" />
}

/** A value in the foot that the owner cannot change, as a picker reads. */
export const fixedLabel =
  "inline-flex h-7 min-w-0 items-center gap-1 px-2 text-xs whitespace-nowrap text-muted-foreground [&>svg]:size-4 [&>svg]:shrink-0"

/** The mono name of an agent or a repository in a picker. */
// oxlint-disable-next-line shadcn/no-arbitrary-values -- the mono face at 11px reads as large as the 12px sans of the foot
export const monoName = "truncate font-mono text-[0.6875rem]"

export function AgentPicker({
  agents,
  agent,
  onPick,
}: {
  /** The agents that take a text. */
  agents: readonly StartAgent[]
  agent: StartAgent
  onPick: (agent: StartAgent) => void
}) {
  return (
    <Combobox<StartAgent>
      items={agents}
      value={agent}
      onValueChange={(next) => {
        if (next !== null) onPick(next)
      }}
      itemToStringLabel={(a) => a.id}
      isItemEqualToValue={(a, b) => a.id === b.id}
      autoHighlight
    >
      <ComboboxTrigger
        data-slot="agent-picker"
        aria-label={`Agent: ${agent.id}`}
        // A long name truncates: the button may shrink below its text.
        render={
          <PromptInputButton
            size="pick"
            data-chosen=""
            className="min-w-0 shrink"
          />
        }
      >
        <BotIcon aria-hidden />
        <span className={monoName}>{agent.id}</span>
        <Chevron />
      </ComboboxTrigger>
      <ComboboxPopup
        side="bottom"
        align="start"
        sideOffset={8}
        className="w-80"
      >
        <ComboboxSearch
          placeholder="Search agents"
          aria-label="Search agents"
        />
        <ComboboxEmpty>No agent has this name.</ComboboxEmpty>
        <ComboboxList>
          {(a: StartAgent) => (
            <ComboboxItem key={a.id} value={a} className="items-start">
              <span className="flex min-w-0 flex-col py-0.5">
                <span className="truncate font-mono text-xs">{a.id}</span>
                {a.description !== "" && (
                  <span className="truncate text-xs text-muted-foreground">
                    {a.description}
                  </span>
                )}
              </span>
            </ComboboxItem>
          )}
        </ComboboxList>
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
          Or type @ in the box to name an agent.
        </p>
      </ComboboxPopup>
    </Combobox>
  )
}

/**
 * The repository of the start. An agent that takes any repository gets a
 * menu, and the start waits for a pick. An agent with a fixed repository,
 * or with none, shows a plain label.
 */
/**
 * Puts focus on `target` when a read again gives the list after a failure,
 * while `on`. The error line leaves with its Try again control, so focus
 * that was on it falls to the body. Focus that the owner moved elsewhere
 * during the read stays there.
 */
export function useFocusAfterList(
  target: React.RefObject<HTMLElement | null>,
  failed: boolean,
  listed: boolean,
  on: boolean,
) {
  const wasFailed = React.useRef(false)
  React.useEffect(() => {
    if (failed) {
      wasFailed.current = true
      return
    }
    // A read again in flight: the list may still come.
    if (!wasFailed.current || !listed) return
    wasFailed.current = false
    const active = document.activeElement
    if (on && (active === null || active === document.body)) {
      target.current?.focus({ preventScroll: true })
    }
  }, [target, failed, listed, on])
}

export function RepositoryPicker({
  mode,
  pick,
  cap,
  open,
  onOpenChange,
  asked,
  onPick,
  trigger,
  listErrorLive,
}: {
  mode: RepositoryMode
  pick: RepositoryPick
  /** The highest network level that the agent allows. */
  cap: ApiNetworkLevel
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * The menu opened for a start with no repository. Its header says so,
   * and a pick starts the thread.
   */
  asked: string | null
  onPick: (name: string) => void
  /** A trigger in place of the picker, as a chip. */
  trigger?: React.ReactElement
  /**
   * False when the error line of the composer says that the list failed,
   * so a screen reader hears it once.
   */
  listErrorLive: boolean
}) {
  // The item that the keys or the pointer highlight in the menu, if any.
  const highlighted = React.useRef<ApiRepository | null>(null)
  // A Try again in the open menu keeps the focus in the menu: on its search
  // field when the list comes, as the search field holds it at the open.
  const search = React.useRef<HTMLInputElement>(null)
  const listShown =
    !pick.pending && !pick.list.isError && pick.list.data !== undefined
  useFocusAfterList(search, !pick.pending && !listShown, listShown, open)
  if (mode.kind === "none") {
    // The label never shrinks: a cut "No repository" loses its meaning. The
    // row of the foot wraps it to a line of its own when it does not fit.
    return (
      <span
        data-slot="repository-picker"
        className={cn(fixedLabel, "shrink-0")}
      >
        <FolderXIcon aria-hidden />
        No repository
      </span>
    )
  }
  if (mode.kind === "fixed") {
    return (
      <span
        data-slot="repository-picker"
        title="Set by the agent"
        className={fixedLabel}
      >
        <FolderGit2Icon aria-hidden />
        <span className={monoName}>{mode.name}</span>
      </span>
    )
  }
  const repositories = pick.list.data
  const picked = repositories?.find((r) => r.name === pick.value) ?? null
  return (
    <Combobox<ApiRepository>
      items={repositories ?? []}
      value={picked}
      open={open}
      onOpenChange={onOpenChange}
      onValueChange={(repository) => {
        if (repository !== null) onPick(repository.name)
      }}
      onItemHighlighted={(repository) => {
        highlighted.current = repository ?? null
      }}
      itemToStringLabel={(repository) => repository.name}
      isItemEqualToValue={(a, b) => a.name === b.name}
      autoHighlight
    >
      <ComboboxTrigger
        data-slot="repository-picker"
        aria-label={
          trigger !== undefined
            ? undefined
            : picked === null
              ? "Select repository"
              : `Repository: ${picked.name}`
        }
        render={
          trigger ?? (
            <PromptInputButton
              size="pick"
              className="min-w-0 shrink"
              data-need={
                picked === null && pick.expected === null ? "" : undefined
              }
              data-chosen={
                picked === null && pick.expected === null ? undefined : ""
              }
            />
          )
        }
      >
        {trigger === undefined && (
          <>
            <FolderGit2Icon aria-hidden />
            {picked === null && pick.expected !== null ? (
              // The list loads: the name that it will likely confirm holds
              // its width under a skeleton, so the foot does not wrap late.
              // It is no pick: the value stays empty until the list has it.
              <span
                aria-hidden
                className={cn(monoName, "relative text-transparent")}
              >
                {pick.expected}
                <Skeleton className="absolute inset-0" />
              </span>
            ) : picked === null ? (
              <span className="truncate">Select repository</span>
            ) : (
              <span className={monoName}>{picked.name}</span>
            )}
            <Chevron />
          </>
        )}
      </ComboboxTrigger>
      <ComboboxPopup
        side="bottom"
        align="start"
        sideOffset={8}
        className="w-80"
      >
        {asked !== null && (
          <p className="border-b px-3 py-2 text-xs font-medium">{asked}</p>
        )}
        <ComboboxSearch
          ref={search}
          placeholder="Search repositories"
          aria-label="Search repositories"
          onKeyDown={(event) => {
            // A start opened the menu, and the list came with the pick of
            // the last visit but no highlight: Enter starts on that pick,
            // as the Enter that opened the menu meant.
            if (
              event.key !== "Enter" ||
              asked === null ||
              highlighted.current !== null ||
              event.currentTarget.value !== "" ||
              picked === null
            ) {
              return
            }
            event.preventBaseUIHandler()
            event.preventDefault()
            onPick(picked.name)
          }}
        />
        {pick.pending ? (
          <div aria-hidden className="flex flex-col gap-1 p-1">
            <div className="flex h-8 items-center px-2">
              <Skeleton className="h-3 w-36" />
            </div>
            <div className="flex h-8 items-center px-2">
              <Skeleton className="h-3 w-44" />
            </div>
            <div className="flex h-8 items-center px-2">
              <Skeleton className="h-3 w-28" />
            </div>
          </div>
        ) : pick.list.isError || repositories === undefined ? (
          <div className="p-2">
            <ListError list={pick.list} live={listErrorLive} />
          </div>
        ) : (
          <>
            <ComboboxEmpty>
              {repositories.length === 0
                ? "The GitHub App reaches no repository."
                : "No repository has this name."}
            </ComboboxEmpty>
            <ComboboxList>
              {(repository: ApiRepository) => (
                <ComboboxItem key={repository.name} value={repository}>
                  <span className="truncate font-mono text-xs">
                    {repository.name}
                  </span>
                  {repository.private && (
                    <>
                      <LockIcon
                        aria-hidden
                        className="size-3 shrink-0 text-muted-foreground"
                      />
                      <span className="sr-only">, private</span>
                    </>
                  )}
                </ComboboxItem>
              )}
            </ComboboxList>
          </>
        )}
        <div className="border-t px-3 py-1">
          <NetworkLine repository={picked} cap={cap} />
          {picked !== null && <WorkflowLine repository={picked.name} />}
        </div>
      </ComboboxPopup>
    </Combobox>
  )
}

export const effortName = (effort: Effort) =>
  `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`

/**
 * The text of the model picker: the model, or with Auto the model that the
 * router picked, else "Auto". `pick` is the pick of the router once it
 * answers with a model of its own.
 */
export function modelShown(value: string, pick: ApiModelPick | null): string {
  if (value !== AUTO) return modelLabel(value)
  return pick === null ? "Auto" : modelLabel(pick.model)
}

/**
 * The face of the effort picker: a menu, or with Auto a fixed label, as the
 * router picks the effort too. Null: the agent has no effort to pick.
 */
export type EffortFace = { fixed: boolean; label: string }

export function effortShown(
  efforts: readonly Effort[],
  value: Effort | null,
  auto: boolean,
  routed: ApiModelPick | null,
): EffortFace | null {
  if (efforts.length === 0) return null
  if (auto) {
    return {
      fixed: true,
      label:
        routed !== null && !routed.fallback
          ? effortName(routed.effort)
          : "Auto",
    }
  }
  return { fixed: false, label: value === null ? "Default" : effortName(value) }
}

/**
 * The model of the start. "Auto" lets the router pick the model and the
 * effort (model pick spec 6). With Auto, the button shows the pick of the
 * router with a spark once it answers.
 */
export function ModelPicker({
  agent,
  value,
  routed,
  routing,
  onChange,
}: {
  agent: StartAgent
  /** A model id, or AUTO. */
  value: string
  /** The pick of the router for the text now, with Auto. */
  routed: ApiModelPick | null
  routing: boolean
  onChange: (model: string) => void
}) {
  const auto = value === AUTO
  // The pick of the router, once it answers with a model of its own.
  const picked = auto && !routing && routed !== null && !routed.fallback
  // The name holds the text of the button, so a screen reader and voice
  // control hear the model too (WCAG 2.5.3). While the router picks, the
  // button shows a bar, and the name says Auto.
  const shown = modelShown(value, picked ? routed : null)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-slot="model-picker"
        render={
          <PromptInputButton
            size="pick"
            aria-label={`Model: ${shown}`}
            title={auto && routed !== null ? routed.reason : undefined}
          />
        }
      >
        {auto && (routing || picked) && (
          <SparklesIcon aria-hidden className="size-3.5" />
        )}
        {auto && routing ? <Skeleton className="h-3 w-12" /> : shown}
        <Chevron />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" className="w-56">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next: string) => onChange(next)}
        >
          {agent.modelPick && (
            <>
              <DropdownMenuRadioItem value={AUTO} className="items-start">
                <span className="flex flex-col">
                  Auto
                  <span className="text-xs text-muted-foreground">
                    The router picks for each task
                  </span>
                </span>
              </DropdownMenuRadioItem>
              <DropdownMenuSeparator />
            </>
          )}
          {agent.models.map((model) => (
            <DropdownMenuRadioItem key={model} value={model} title={model}>
              {modelLabel(model)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * The effort of the start. With Auto, the router picks it too, so the
 * button shows the pick of the router and does not open.
 */
export function EffortPicker({
  agent,
  value,
  auto,
  routed,
  onChange,
}: {
  agent: StartAgent
  value: Effort | null
  auto: boolean
  routed: ApiModelPick | null
  onChange: (effort: Effort) => void
}) {
  const face = effortShown(agent.efforts, value, auto, routed)
  if (face === null) return null
  if (face.fixed) {
    return (
      <span
        data-slot="effort-picker"
        title="The router picks the effort too"
        className={fixedLabel}
      >
        {face.label}
      </span>
    )
  }
  const shown = face.label
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-slot="effort-picker"
        render={
          <PromptInputButton size="pick" aria-label={`Effort: ${shown}`} />
        }
      >
        {shown}
        <Chevron />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" className="w-44">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Effort</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={value ?? ""}
            onValueChange={(next: Effort) => onChange(next)}
          >
            {agent.efforts.map((level) => (
              <DropdownMenuRadioItem key={level} value={level}>
                {effortName(level)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
