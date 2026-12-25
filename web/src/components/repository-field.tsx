import { LockIcon } from "lucide-react"
import * as React from "react"

import {
  repositoriesFailed,
  useRecentAgentRuns,
  useRepositories,
  useSetRepositoryNetwork,
} from "@/api/queries"
import {
  NETWORK_LEVELS,
  NETWORK_WORDS,
  lastRepository,
  runNetwork,
  sinceLabel,
} from "@/api/repository-view"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
} from "@/components/ui/combobox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { WorkflowLine, WorkflowLineSkeleton } from "@/components/workflow-line"
import { LIST_RETRY, useFocusAfterList } from "@/hooks/use-focus-after-list"
import { useMinute } from "@/hooks/use-minute"
import { recall, remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

import type { ApiNetworkLevel, ApiRepository } from "@platform/http/api-types"

/**
 * Where the browser keeps, for each agent, the repository that its form
 * opened on the last time the list answered: `from` is the repository of the
 * newest run, and `name` what the list found for it (null when the list did
 * not have it, or when every read of the list failed).
 */
const OPENED_REPOSITORIES = "opened-repositories"
type OpenedRepository = { from: string; name: string | null }

/**
 * The repository that the form of the agent will open on, before the list
 * loads: the repository of its newest run, unless the last list did not
 * have it. A newer run on another repository counts over the last list.
 */
export function expectedRepository(
  agentId: string,
  wanted: string | null,
): string | null {
  if (wanted === null) return null
  const opened = recall<Record<string, OpenedRepository>>(OPENED_REPOSITORIES)
  const last = opened?.[agentId]
  return last?.from === wanted ? last.name : wanted
}

export type RepositoryPick = ReturnType<typeof useRepositoryPick>

/**
 * The repository of a start, for an agent with a workspace and no fixed
 * repository (M4 6.15). With no pick, it is `preferred` (the repository that
 * a handoff names), else the repository of the newest run of the agent, when
 * the list still has it. `agentId` is undefined when the picked agent needs
 * no picker, and then nothing loads.
 */
export function useRepositoryPick(
  agentId: string | undefined,
  preferred?: string,
  // False loads nothing, but keeps the pick, as for a form that closes.
  enabled = true,
) {
  const list = useRepositories(agentId !== undefined && enabled)
  // A handoff names its repository, so the runs of the agent do not count.
  const recent = useRecentAgentRuns(
    preferred === undefined && enabled ? agentId : undefined,
  )
  const [picked, setPicked] = React.useState<{
    agentId: string
    name: string | null
  } | null>(null)
  const repositories = list.data
  const wanted = preferred ?? lastRepository(recent.data?.runs ?? [])
  const found = findRepository(repositories, wanted)?.name ?? null
  const value =
    picked !== null && picked.agentId === agentId ? picked.name : found
  // The skeleton of the next visit opens on what this form opened on: the
  // name that the list found, or none when every read of the list failed.
  const settled = (list.isSuccess || list.isError) && preferred === undefined
  React.useEffect(() => {
    if (!settled || agentId === undefined || wanted === null) return
    const opened =
      recall<Record<string, OpenedRepository>>(OPENED_REPOSITORIES) ?? {}
    remember(OPENED_REPOSITORIES, {
      ...opened,
      [agentId]: { from: wanted, name: found },
    })
  }, [settled, agentId, wanted, found])
  return {
    list,
    /**
     * The repository that the form will likely open on, to draw while the
     * list loads. It is never the value: only the list confirms a name.
     * It goes at the first failed read, when the router stops its wait.
     */
    expected:
      list.isPending &&
      list.failureCount === 0 &&
      agentId !== undefined &&
      preferred === undefined
        ? expectedRepository(agentId, wanted)
        : null,
    // When the runs fail to load, the picker starts empty.
    pending: list.isPending || (preferred === undefined && recent.isPending),
    /** Every read of the list so far failed (`repositoriesFailed`). */
    failed: repositoriesFailed(list),
    // Whether the form will open on a repository, so the skeleton holds its
    // workflow line. While the runs load, most forms do.
    expectsRepository:
      wanted !== null || (preferred === undefined && recent.isPending),
    value,
    pick: (name: string | null) => {
      if (agentId !== undefined) setPicked({ agentId, name })
    },
    reset: () => setPicked(null),
  }
}

/**
 * The repository of the list with this name. A ticket run records the name
 * in lower case, and GitHub names do not count case, so case does not count
 * here. The caller takes the name of the list.
 */
export function findRepository(
  repositories: readonly ApiRepository[] | undefined,
  name: string | null,
): ApiRepository | undefined {
  if (name === null) return undefined
  const key = name.toLowerCase()
  return repositories?.find((r) => r.name.toLowerCase() === key)
}

const LEVEL_NAMES: Record<ApiNetworkLevel, string> = {
  none: "None",
  limited: "Limited",
  full: "Full",
}

export function RepositoryField({
  id = "start-repository",
  pick,
  cap,
  error,
  note,
  onPick,
  inputRef,
}: {
  /** The id of the input. Its error line takes this id with `-error`. */
  id?: string
  pick: RepositoryPick
  /** The highest level that the agent allows. */
  cap: ApiNetworkLevel
  /** A refusal of the repository, from the form or the service. */
  error: string | undefined
  /** A line under the network line, such as what a pick changes. */
  note?: React.ReactNode
  onPick: () => void
  inputRef?: React.Ref<HTMLInputElement>
}) {
  const now = useMinute()
  const { list, value } = pick
  const repositories = list.data
  const picked = repositories?.find((r) => r.name === value) ?? null
  // The input shows when the recent runs load too, so the hook waits for
  // them.
  useFocusAfterList(
    () => document.getElementById(id),
    pick.failed,
    repositories !== undefined && !pick.pending,
    true,
  )

  return (
    <div className="grid gap-1.5" data-slot="repository-field">
      <Label htmlFor={id} className="text-ui">
        Repository
      </Label>
      {pick.pending && !pick.failed ? (
        <FieldSkeleton workflows={pick.expectsRepository} />
      ) : list.isError || repositories === undefined ? (
        <ListError list={list} />
      ) : (
        <>
          <Combobox<ApiRepository>
            items={repositories}
            value={picked}
            onValueChange={(repository) => {
              pick.pick(repository?.name ?? null)
              onPick()
            }}
            itemToStringLabel={(repository) => repository.name}
            isItemEqualToValue={(a, b) => a.name === b.name}
            autoHighlight
          >
            <ComboboxInput
              id={id}
              ref={inputRef}
              placeholder="Search repositories"
              className="font-mono text-ui placeholder:font-sans"
              aria-invalid={error !== undefined}
              aria-describedby={error === undefined ? undefined : `${id}-error`}
            />
            <ComboboxPopup>
              <ComboboxEmpty>
                {repositories.length === 0
                  ? "The GitHub App reaches no repository."
                  : "No repository has this name."}
              </ComboboxEmpty>
              <ComboboxList>
                {(repository: ApiRepository) => (
                  <ComboboxItem
                    key={repository.name}
                    value={repository}
                    className="items-start"
                  >
                    <RepositoryRow repository={repository} now={now} />
                  </ComboboxItem>
                )}
              </ComboboxList>
            </ComboboxPopup>
          </Combobox>
          <NetworkLine repository={picked} cap={cap} />
          {picked !== null && <WorkflowLine repository={picked.name} />}
          {note}
        </>
      )}
      {/* The live region stays in the page, so a new message is read. */}
      <p
        id={`${id}-error`}
        role="alert"
        className="text-xs leading-5 text-destructive empty:hidden"
      >
        {error}
      </p>
    </div>
  )
}

/**
 * The repository of an agent that fixes one, as a line that does not change
 * (M4 6.15), with the network line of that repository. The level shows and
 * changes here too. `enabled` is false while the form is closed, and then
 * nothing loads.
 */
export function FixedRepositoryField({
  name,
  cap,
  enabled,
}: {
  name: string
  /** The highest level that the agent allows. */
  cap: ApiNetworkLevel
  enabled: boolean
}) {
  const list = useRepositories(enabled)
  const repository = findRepository(list.data, name) ?? null
  return (
    <div className="grid gap-1.5" data-slot="fixed-repository-field">
      <p className="text-ui leading-none font-medium">Repository</p>
      <p className="flex h-8 items-center justify-between gap-2 rounded-lg border bg-muted/40 px-2.5">
        <span className="truncate font-mono text-ui">
          {repository?.name ?? name}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          Set by the agent
        </span>
      </p>
      {list.isPending && !repositoriesFailed(list) ? (
        <>
          <div className="flex h-6 items-center">
            <Skeleton className="h-3.5 w-56" />
          </div>
          <WorkflowLineSkeleton />
        </>
      ) : list.isError || list.data === undefined ? (
        <ListError list={list} />
      ) : repository === null ? (
        <p
          role="alert"
          className="flex min-h-6 items-center text-xs leading-5 text-destructive"
        >
          The GitHub App does not reach this repository, so a run will fail.
        </p>
      ) : (
        <>
          <NetworkLine repository={repository} cap={cap} />
          <WorkflowLine repository={repository.name} />
        </>
      )}
    </div>
  )
}

/** The place of the picker and its network line while the list loads. */
function FieldSkeleton({ workflows }: { workflows: boolean }) {
  // The same height as the input, the network line and, when the form opens
  // on a repository, the workflow line.
  return (
    <>
      <Skeleton className="h-8 rounded-lg" />
      <div className="flex h-6 items-center">
        <Skeleton className="h-3.5 w-56" />
      </div>
      {workflows && <WorkflowLineSkeleton />}
    </>
  )
}

export function ListError({
  list,
  live = true,
}: {
  list: ReturnType<typeof useRepositories>
  /**
   * False when another alert on the page already says that the list
   * failed, so a screen reader reads the text once.
   */
  live?: boolean
}) {
  return (
    <div
      role={live ? "alert" : undefined}
      className="flex min-h-8 items-center justify-between gap-2 rounded-lg border border-dashed px-2.5 py-1 text-xs leading-5 text-muted-foreground"
    >
      <span>
        Couldn’t read the repositories.
        <RetryStatus list={list} />
      </span>
      <RetryButton list={list} />
    </div>
  )
}

/**
 * The Try again of the list. It stays, and keeps focus, while it reads
 * again, with no hover. The label is in the foreground.
 */
export function RetryButton({
  list,
  className,
}: {
  list: ReturnType<typeof useRepositories>
  className?: string
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className={cn("aria-disabled:pointer-events-none", className)}
      disabled={list.isFetching}
      focusableWhenDisabled
      onClick={() => void list.refetch()}
      {...{ [LIST_RETRY]: "" }}
    >
      <span className="text-foreground">Try again</span>
    </Button>
  )
}

/**
 * Text for a screen reader in an alert about the list: after a read again
 * fails, it says so. It empties while a read runs, so each failed read adds
 * the text again, and the alert reads it again. The text of the alert stays
 * the same through a read, so it would be silent.
 */
export function RetryStatus({
  list,
}: {
  list: ReturnType<typeof useRepositories>
}) {
  const again =
    repositoriesFailed(list) && list.errorUpdateCount > 1 && !list.isFetching
  return (
    <span className="sr-only">
      {again ? " Still couldn’t read the repositories." : ""}
    </span>
  )
}

function RepositoryRow({
  repository,
  now,
}: {
  repository: ApiRepository
  now: number
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col py-0.5">
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate font-mono text-ui">{repository.name}</span>
        {repository.private && (
          <>
            <LockIcon aria-hidden className="size-3 shrink-0 opacity-60" />
            <span className="sr-only">, private</span>
          </>
        )}
        {repository.pushedAt !== null && (
          <span className="ml-auto shrink-0 ps-2 text-xs num opacity-60">
            <span className="sr-only">, last push </span>
            {sinceLabel(repository.pushedAt, now)}
          </span>
        )}
      </span>
      {repository.description !== null && repository.description !== "" && (
        <span className="truncate text-xs opacity-60">
          {repository.description}
        </span>
      )}
    </span>
  )
}

/**
 * One line under the picker: the level that the run gets and what it
 * reaches. "Change" sets the level of the repository. Full asks once more.
 */
export function NetworkLine({
  repository,
  cap,
}: {
  repository: ApiRepository | null
  cap: ApiNetworkLevel
}) {
  const setNetwork = useSetRepositoryNetwork()
  const [confirm, setConfirm] = React.useState(false)
  if (repository === null) {
    return (
      <p className="flex h-6 items-center text-xs text-muted-foreground">
        Pick a repository to see its network level.
      </p>
    )
  }
  // While the change saves and the list loads again, the line shows the
  // new level.
  const sent = setNetwork.isPending ? setNetwork.variables : undefined
  const level =
    sent !== undefined && sent.repository === repository.name
      ? sent.level
      : repository.network
  const shown = runNetwork(level, cap)
  const change = (next: ApiNetworkLevel) =>
    setNetwork.mutate({ repository: repository.name, level: next })

  return (
    <>
      <div className="flex min-h-6 items-center justify-between gap-2 text-xs leading-5 text-muted-foreground">
        <p data-network={shown.level}>
          <span className="font-medium text-foreground">
            Network: {shown.level}.
          </span>{" "}
          {shown.capped
            ? "The agent allows no more."
            : NETWORK_WORDS[shown.level]}
        </p>
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={setNetwork.isPending}
            render={
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="-me-2"
              />
            }
          >
            Change
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuRadioGroup
              value={level}
              onValueChange={(next: ApiNetworkLevel) => {
                if (next === level) return
                if (next === "full") setConfirm(true)
                else change(next)
              }}
            >
              {NETWORK_LEVELS.map((option) => (
                <DropdownMenuRadioItem
                  key={option}
                  value={option}
                  closeOnClick
                  className="items-start"
                >
                  <span className="flex flex-col">
                    {LEVEL_NAMES[option]}
                    <span className="text-xs text-muted-foreground">
                      {NETWORK_WORDS[option]}
                    </span>
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {setNetwork.error &&
        setNetwork.variables?.repository === repository.name && (
          <p role="alert" className="text-xs leading-5 text-destructive">
            {setNetwork.error.message}
          </p>
        )}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Allow full network?</AlertDialogTitle>
            <AlertDialogDescription>
              The sandbox can send the source of{" "}
              <span className="font-mono text-foreground">
                {repository.name}
              </span>{" "}
              to any public host.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm">Cancel</AlertDialogCancel>
            <Button
              size="sm"
              onClick={() => {
                setConfirm(false)
                change("full")
              }}
            >
              Allow full network
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
