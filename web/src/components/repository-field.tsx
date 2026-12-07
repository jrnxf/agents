import { LockIcon } from "lucide-react"
import * as React from "react"

import {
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
import { useMinute } from "@/hooks/use-minute"

import type { ApiNetworkLevel, ApiRepository } from "@platform/http/api-types"

export type RepositoryPick = ReturnType<typeof useRepositoryPick>

/**
 * The repository of a start, for an agent with a workspace and no fixed
 * repository (M4 6.15). With no pick, it is the repository of the newest run
 * of the agent, when the list still has it. `agentId` is undefined when the
 * picked agent needs no picker, and then nothing loads.
 */
export function useRepositoryPick(agentId: string | undefined) {
  const list = useRepositories(agentId !== undefined)
  const recent = useRecentAgentRuns(agentId)
  const [picked, setPicked] = React.useState<{
    agentId: string
    name: string | null
  } | null>(null)
  const repositories = list.data
  const last = lastRepository(recent.data?.runs ?? [])
  const value =
    picked !== null && picked.agentId === agentId
      ? picked.name
      : // A ticket run records the name in lower case, so case does not
        // count. The pick takes the name of the list.
        (repositories?.find(
          (r) => last !== null && r.name.toLowerCase() === last.toLowerCase(),
        )?.name ?? null)
  return {
    list,
    // When the runs fail to load, the picker starts empty.
    pending: list.isPending || recent.isPending,
    value,
    pick: (name: string | null) => {
      if (agentId !== undefined) setPicked({ agentId, name })
    },
    reset: () => setPicked(null),
  }
}

const LEVEL_NAMES: Record<ApiNetworkLevel, string> = {
  none: "None",
  limited: "Limited",
  full: "Full",
}

export function RepositoryField({
  pick,
  cap,
  error,
  onPick,
  inputRef,
}: {
  pick: RepositoryPick
  /** The highest level that the agent allows. */
  cap: ApiNetworkLevel
  /** A refusal of the repository, from the form or the service. */
  error: string | undefined
  onPick: () => void
  inputRef?: React.Ref<HTMLInputElement>
}) {
  const now = useMinute()
  const { list, value } = pick
  const repositories = list.data
  const picked = repositories?.find((r) => r.name === value) ?? null

  return (
    <div className="grid gap-1.5" data-slot="repository-field">
      <Label htmlFor="start-repository" className="text-[0.8125rem]">
        Repository
      </Label>
      {pick.pending ? (
        // The same height as the input and the network line.
        <>
          <Skeleton className="h-8 rounded-lg" />
          <div className="flex h-6 items-center">
            <Skeleton className="h-3.5 w-56" />
          </div>
        </>
      ) : list.isError || repositories === undefined ? (
        <div
          role="alert"
          className="flex min-h-8 items-center justify-between gap-2 rounded-lg border border-dashed px-2.5 py-1 text-xs leading-5 text-muted-foreground"
        >
          GitHub did not give the repository list. Try again soon.
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={list.isFetching}
            onClick={() => void list.refetch()}
          >
            Try again
          </Button>
        </div>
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
              id="start-repository"
              ref={inputRef}
              placeholder="Search repositories"
              className="font-mono text-[0.8125rem] placeholder:font-sans"
              aria-invalid={error !== undefined}
              aria-describedby={
                error === undefined ? undefined : "start-repository-error"
              }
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
        </>
      )}
      {/* The live region stays in the page, so a new message is read. */}
      <p
        id="start-repository-error"
        role="alert"
        className="text-xs leading-5 text-destructive empty:hidden"
      >
        {error}
      </p>
    </div>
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
        <span className="truncate font-mono text-[0.8125rem]">
          {repository.name}
        </span>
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
function NetworkLine({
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
