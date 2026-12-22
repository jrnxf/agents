import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
// The new thread page of the protocol source (thread screens spec 5.13,
// issue 06): "What should the agent do?", and the composer with the
// repository and place chips, the mode and model picks, and Send. Send makes
// `thread.create`, after the trust step for a folder that the owner has not
// trusted, and opens the new thread with its first message as pending.
import {
  folderItem,
  newThreadModelPick,
  newThreadModePick,
  lastModel,
  placeDefault,
  placeOf,
  newThreadProviderPick,
  repositoryItems,
  repositoryMode,
  createOrRetry,
  type RepositoryItem,
  type RunsOn,
  type SettingsPort,
  type ThreadCreate,
  type TrustMarks,
  withLastModel,
} from "@jrnxf/agents/chat/client"
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { ShieldAlertIcon, ShieldIcon, SquarePenIcon } from "lucide-react"
import * as React from "react"

import { HOST_SPEAKS, type ChooseFolder } from "@/api/new-thread-ports"
import { protocolInfoQuery, protocolThreadsQuery } from "@/api/protocol-source"
import {
  ComposerShell,
  type ComposerShellProps,
} from "@/components/chat/composer"
import { PageHeader } from "@/components/page"
import { RepoMark } from "@/components/repo-mark"
import { PlaceChip, RepositoryChip } from "@/components/thread/new-thread-chips"
import {
  PHONE_BOX,
  PHONE_COMPOSER,
  Pick,
  handOffFirstMessage,
} from "@/components/thread/thread-composer"
import { ThreadEditor } from "@/components/thread/thread-editor"
import {
  PhoneHeader,
  PhoneHeaderSkeleton,
  PlusSheet,
} from "@/components/thread/thread-phone"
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
import { Skeleton } from "@/components/ui/skeleton"
import { useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

import type { ProtocolClient } from "@/api/protocol-client"

/** The draft of the page. It stays when the owner leaves and comes back. */
let draft = ""

// oxlint-disable-next-line shadcn/no-arbitrary-values -- 15px, the prompt of the round 12 mock, between two steps of the scale
const promptClass = "text-[15px] font-semibold text-foreground"

const composerColumn =
  "mx-auto flex w-full max-w-2xl flex-col gap-2 px-5 pb-4.5"

/** "What should the agent do?", in the middle of the page. */
function NewThreadPrompt() {
  return (
    <div className="flex flex-1 items-center justify-center px-6">
      <div className="flex flex-col items-center gap-1.5 text-center text-ui text-muted-foreground">
        <SquarePenIcon aria-hidden className="size-5.5" />
        <h2 className={promptClass}>What should the agent do?</h2>
        <p>Pick a repository and where it runs, under the field.</p>
      </div>
    </div>
  )
}

/** The chips, the mode and model picks, and Send, as bars. */
const CHIP_BARS = [
  "w-24 rounded-md",
  "w-20 rounded-md",
  "ml-auto w-16 rounded-md",
  "w-16 rounded-md",
  "w-20 rounded-md",
  "w-7 rounded-full",
]

/**
 * The page while the runner loads: the prompt as it will show, and the box
 * of the composer at its size, with the chips and the picks as bars.
 */
export function ProtocolNewThreadSkeleton() {
  const phone = useIsPhone()
  if (phone) return <PhoneNewThreadSkeleton />
  return (
    <div
      data-screen="new-thread"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="New thread" />
      <div className="flex min-h-0 flex-1 flex-col">
        <NewThreadPrompt />
        <div className={composerColumn}>
          <div className="flex h-27.75 flex-col justify-between rounded-lg border bg-card p-2.5">
            <span className="flex h-5 items-center px-1">
              <Skeleton className="h-3 w-32" />
            </span>
            <div className="flex items-center gap-2">
              {CHIP_BARS.map((bar) => (
                <div key={bar} className={cn("h-7 overflow-hidden", bar)}>
                  <Skeleton className="size-full" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** The repository chips of the phone page, as bars. */
const CHIP_SKELETONS = [
  "h-8.5 w-28 overflow-hidden rounded-lg",
  "h-8.5 w-24 overflow-hidden rounded-lg",
  "h-8.5 w-32 overflow-hidden rounded-lg",
]

/** The phone page while the runner loads, in the shape of the phone page. */
function PhoneNewThreadSkeleton() {
  return (
    <div
      data-screen="new-thread"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PhoneHeaderSkeleton />
      <div className="flex min-h-0 flex-1 flex-col px-4">
        <span className={SECTION}>
          <Skeleton className="h-3 w-20" />
        </span>
        <div className="flex flex-wrap gap-1.5">
          {CHIP_SKELETONS.map((bar) => (
            <div key={bar} className={bar}>
              <Skeleton className="size-full" />
            </div>
          ))}
        </div>
      </div>
      <div className={cn(composerColumn, PHONE_COMPOSER)}>
        <div className="h-23 overflow-hidden rounded-2xl">
          <Skeleton className="size-full" />
        </div>
      </div>
    </div>
  )
}

/** The label over the repository chips of the phone page (round 12). */
const SECTION =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- 12.5px, the section label of the round 12 phone, between two steps of the scale
  "mt-0.5 flex h-7 items-center text-[12.5px] font-semibold text-muted-foreground"

/** The phone page with no folder: a thread in a new folder starts on the Mac. */
const NO_REPOSITORY = "No repository yet. Start the first thread on the Mac."

/** The phone has no trust dialog: the Mac trusts a folder first. */
const TRUST_ON_MAC = "Trust it on the Mac first"

/** The text of a refusal or a failed request. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : "The thread did not start."
}

/** The error line while the runner does not answer. */
const RUNNER_DOWN = "The runner did not answer. Send works when it answers."

/** While a read fails, it asks the runner again each 5s. */
function retryDown(query: { state: { status: string } }): number | false {
  return query.state.status === "error" ? 5000 : false
}

/** No thread yet: the list of a runner that did not answer. */
const NO_SUMMARIES: never[] = []

export function ProtocolNewThreadPage({
  client,
  settings,
  trust,
  chooseFolder,
  down,
}: {
  client: ProtocolClient
  settings: SettingsPort
  trust: TrustMarks
  /** The folder dialog. Null: the window has none. */
  chooseFolder: ChooseFolder | null
  /** True when the runner did not answer the loader. */
  down: boolean
}) {
  // The loader filled both, unless the runner was down. Then the page shows
  // with no folder and the reason, and fills when a refetch answers.
  const infoQuery = useQuery({
    ...protocolInfoQuery,
    refetchInterval: retryDown,
  })
  const threadsQuery = useQuery({
    ...protocolThreadsQuery,
    refetchInterval: retryDown,
  })
  const providersQuery = useQuery({
    queryKey: ["protocol", "providers"],
    queryFn: () => client.providers(),
    refetchOnMount: "always",
    refetchInterval: retryDown,
  })
  const providers = providersQuery.data ?? []
  const info = infoQuery.data ?? null
  const summaries = threadsQuery.data ?? NO_SUMMARIES
  const missing =
    info === null ||
    threadsQuery.data === undefined ||
    providersQuery.data === undefined
  const failed =
    down || providersQuery.isError || infoQuery.isError || threadsQuery.isError
  const unreachable = failed && missing ? RUNNER_DOWN : null
  const navigate = useNavigate()
  const saved = React.useSyncExternalStore(settings.subscribe, settings.read)

  const [text, setTextState] = React.useState(draft)
  const setText = (next: string) => {
    draft = next
    setTextState(next)
  }
  const listed = React.useMemo(() => repositoryItems(summaries), [summaries])
  // The folder of the chip: the folder used last when the page opens, then
  // the pick of the owner. A refetch that reorders the list does not move
  // it. A folder that the dialog gave shows before a thread has it.
  const [picked, setPicked] = React.useState<RepositoryItem | null>(
    () => listed[0] ?? null,
  )
  if (picked === null && listed[0] !== undefined) setPicked(listed[0])
  const items =
    picked === null || listed.some((i) => i.folder === picked.folder)
      ? listed
      : [picked, ...listed]
  const item =
    picked === null
      ? null
      : (listed.find((i) => i.folder === picked.folder) ?? picked)
  const [providerId, setProviderId] = React.useState<string | null>(null)
  const provider = providers.find((p) => p.id === providerId) ?? providers[0]
  const [model, setModel] = React.useState<string | null>(null)
  const [effort, setEffort] = React.useState<string>()
  const [pickedMode, setPickedMode] = React.useState<string | null>(null)
  function pickProvider(id: string) {
    setProviderId(id)
    setModel(null)
    setEffort(undefined)
    setPickedMode(null)
  }
  const mode = provider
    ? (pickedMode ?? repositoryMode(saved, item?.repository, provider))
    : null
  const providerPick = provider
    ? newThreadProviderPick(providers, provider)
    : null
  // The pick of this page, else the last pick of the owner, while the
  // provider lists it, else the default model of the provider.
  const chosenModel = provider ? (model ?? lastModel(saved, provider)) : null
  const modePick = provider ? newThreadModePick(provider, mode) : null
  const modelPick = provider
    ? newThreadModelPick(provider, chosenModel, effort)
    : null
  function pickModel(next: string, option: string) {
    if (option === "effort") {
      setEffort(next || undefined)
      return
    }
    if (!provider) return
    setEffort(
      newThreadModelPick(provider, next, modelPick?.effort?.value).effort
        ?.value || undefined,
    )
    setModel(next)
    settings.write(withLastModel(settings.read(), provider.id, next))
  }
  const reason =
    provider?.ready === false
      ? (provider.reason ?? "This provider is not ready.")
      : null
  const noProviders =
    providersQuery.data?.length === 0 ? "This runner has no providers." : null
  const [pickedPlace, setPickedPlace] = React.useState<RunsOn | null>(null)
  const place =
    pickedPlace ?? placeDefault(saved, item?.repository, HOST_SPEAKS)
  const places: RunsOn[] = HOST_SPEAKS ? ["mac", "host"] : ["mac"]

  const [asking, setAsking] = React.useState(false)
  const [sending, setSending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const field = React.useRef<HTMLDivElement>(null)
  // The `thread.create` of a send that failed: it may have reached the
  // runner, so a Send of the same draft sends it again.
  const kept = React.useRef<ThreadCreate | null>(null)

  const runner = info?.id ?? null
  const empty = text.trim() === ""
  const ready =
    item !== null && runner !== null && provider?.ready === true && !sending

  async function start() {
    if (item === null || runner === null || !provider || empty || sending)
      return
    // TODO(desktop shell issue 10): send the place chip with the command.
    // Each thread runs on this Mac until a host runner speaks the protocol.
    const command = createOrRetry(kept.current, {
      runner,
      place: placeOf(item),
      provider,
      model: chosenModel ?? provider.defaultModel,
      ...(modelPick?.effort?.value ? { effort: modelPick.effort.value } : {}),
      mode,
      text,
    })
    if (command === null) return
    setSending(true)
    setError(null)
    try {
      const receipt = await client.command(command)
      // A refusal is an answer: the runner made no thread, and keeps the
      // refusal for this id, so the next Send makes a new command.
      kept.current = null
      if (receipt.state === "refused") {
        setError(receipt.reason.message)
        return
      }
    } catch (failure) {
      kept.current = command
      setError(reasonOf(failure))
      return
    } finally {
      setSending(false)
    }
    handOffFirstMessage(command.thread, {
      command: {
        type: "message.send",
        id: command.id,
        thread: command.thread,
        draft: command.message,
        how: "auto",
      },
      state: "accepted",
      reason: null,
    })
    setText("")
    void navigate({
      to: "/threads/$threadId",
      params: { threadId: command.thread },
    })
  }

  function submit() {
    if (item === null || empty || !ready) return
    if (trust.needsTrust(item.folder)) {
      setAsking(true)
      return
    }
    void start()
  }

  async function choose() {
    if (chooseFolder === null) return
    let folder: string | null = null
    try {
      folder = await chooseFolder()
    } catch (failure) {
      setError(reasonOf(failure))
    }
    if (folder !== null) {
      setPicked(folderItem(folder))
      setPickedPlace(null)
      setPickedMode(null)
    }
    field.current?.focus()
  }

  // The phone (spec 5.12): the repository as chips over the composer, and
  // the mode and the model in the plus sheet. It has no folder dialog and no
  // trust dialog: a new folder and its trust start on the Mac.
  const phone = useIsPhone()
  const [plusOpen, setPlusOpen] = React.useState(false)
  const plusButton = React.useRef<HTMLButtonElement>(null)
  const renderField: NonNullable<ComposerShellProps["field"]> = (shell) => (
    <ThreadEditor
      {...shell}
      fieldRef={field}
      value={text}
      onChange={setText}
      phone={phone}
      autoFocus={!phone}
      label="Task"
      placeholder={phone ? "What should the agent do?" : "Describe the task"}
    />
  )

  if (phone) {
    const untrusted = item !== null && trust.needsTrust(item.folder)
    const noRepository = listed.length === 0 && unreachable === null
    return (
      <div data-screen="new-thread" className="flex h-full min-h-0 flex-col">
        <PhoneHeader title="New thread" line="Runs on this Mac" />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
          {noRepository ? (
            <p
              data-slot="new-thread-no-repository"
              className="m-auto max-w-64 text-center text-sm text-muted-foreground"
            >
              {NO_REPOSITORY}
            </p>
          ) : (
            <>
              <h2 className={SECTION}>Repository</h2>
              <RadioGroup
                value={item?.folder ?? null}
                aria-label="Repository"
                data-slot="new-thread-repositories"
                className="flex flex-wrap gap-1.5"
                onValueChange={(folder) => {
                  const choice = listed.find((one) => one.folder === folder)
                  if (choice === undefined) return
                  setPicked(choice)
                  setPickedPlace(null)
                  setPickedMode(null)
                }}
              >
                {listed.map((choice) => (
                  <Radio.Root
                    key={choice.folder}
                    value={choice.folder}
                    nativeButton
                    render={<button type="button" aria-label={choice.label} />}
                    title={choice.folder}
                    className="inline-flex h-8.5 max-w-full items-center gap-1.5 rounded-lg border px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-foreground data-checked:bg-muted"
                  >
                    <RepoMark
                      label={choice.label}
                      repository={choice.repository}
                      className="size-4"
                    />
                    <span className="truncate">{choice.label}</span>
                  </Radio.Root>
                ))}
              </RadioGroup>
              {untrusted && (
                <p
                  data-slot="new-thread-trust-on-mac"
                  className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground"
                >
                  <ShieldAlertIcon aria-hidden className="size-4" />
                  {TRUST_ON_MAC}
                </p>
              )}
            </>
          )}
        </div>
        <div
          data-slot="new-thread-composer"
          className={cn(composerColumn, PHONE_COMPOSER)}
        >
          <ComposerShell
            field={renderField}
            onSubmit={() => {
              if (!untrusted) void start()
            }}
            placeholder="What should the agent do?"
            label="Task"
            empty={empty}
            send={{ pending: sending, ready: ready && !untrusted }}
            plus={() => setPlusOpen(true)}
            plusRef={plusButton}
            className={PHONE_BOX}
            error={reason ?? noProviders ?? error ?? unreachable}
          />
          <PlusSheet
            open={plusOpen}
            onOpenChange={setPlusOpen}
            provider={providerPick}
            mode={modePick}
            model={modelPick}
            onPick={(option, value) => {
              if (option === providerPick?.option) pickProvider(value)
              else if (option === modePick?.option) setPickedMode(value)
              else pickModel(value, option)
            }}
            addFiles={null}
            opener={plusButton}
          />
        </div>
      </div>
    )
  }

  return (
    <div data-screen="new-thread" className="flex h-full min-h-0 flex-col">
      <PageHeader title="New thread" />
      <div className="flex min-h-0 flex-1 flex-col">
        <NewThreadPrompt />
        <div data-slot="new-thread-composer" className={composerColumn}>
          <ComposerShell
            field={renderField}
            onSubmit={submit}
            placeholder="Describe the task"
            label="Task"
            empty={empty}
            send={{ pending: sending, ready }}
            className="**:data-[size=pick]:shrink *:data-[slot=input-group]:rounded-lg"
            tools={
              <>
                <RepositoryChip
                  items={items}
                  value={item}
                  onPick={(next) => {
                    setPicked(next)
                    setPickedPlace(null)
                    setPickedMode(null)
                  }}
                  onChoose={chooseFolder === null ? null : () => void choose()}
                />
                <PlaceChip
                  value={place}
                  choices={places}
                  onPick={setPickedPlace}
                />
              </>
            }
            options={
              providerPick &&
              modePick &&
              modelPick && (
                <>
                  <Pick
                    pick={providerPick}
                    label="Provider"
                    onPick={pickProvider}
                  />
                  <Pick
                    pick={modePick}
                    label="Mode"
                    icon={<ShieldIcon className="size-3.5" />}
                    onPick={setPickedMode}
                  />
                  <Pick pick={modelPick} label="Model" onPick={pickModel} />
                </>
              )
            }
            error={reason ?? noProviders ?? error ?? unreachable}
          />
        </div>
      </div>
      <TrustDialog
        folder={asking ? (item?.folder ?? null) : null}
        onCancel={() => {
          setAsking(false)
          field.current?.focus()
        }}
        onTrust={(folder) => {
          trust.trust(folder)
          setAsking(false)
          void start()
        }}
      />
    </div>
  )
}

/**
 * "Trust this folder?": before the first thread in a folder that the owner
 * has not trusted. "Cancel" keeps the draft.
 */
function TrustDialog({
  folder,
  onCancel,
  onTrust,
}: {
  folder: string | null
  onCancel: () => void
  onTrust: (folder: string) => void
}) {
  // The path stays while the dialog closes, so its text does not jump.
  const [shown, setShown] = React.useState(folder)
  if (folder !== null && folder !== shown) setShown(folder)
  return (
    <AlertDialog
      open={folder !== null}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <AlertDialogContent data-slot="new-thread-trust">
        <AlertDialogHeader>
          <AlertDialogTitle>Trust this folder?</AlertDialogTitle>
          <code className="block rounded-md bg-muted px-2 py-1.5 text-left font-mono text-xs break-all">
            {shown}
          </code>
          <AlertDialogDescription>
            The agent runs the hooks and the MCP servers of this repository on
            its first turn. Only trust a folder whose code you know.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            autoFocus
            onClick={() => {
              if (folder !== null) onTrust(folder)
            }}
          >
            Trust and start
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
