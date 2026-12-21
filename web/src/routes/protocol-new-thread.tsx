// The new thread page of the protocol source (thread screens spec 5.13,
// issue 06): "What should the agent do?", and the composer with the
// repository and place chips, the mode and model picks, and Send. Send makes
// `thread.create`, after the trust step for a folder that the owner has not
// trusted, and opens the new thread with its first message as pending.
import {
  DEFAULT_MODEL,
  createCommand,
  folderItem,
  newThreadModelPick,
  newThreadModePick,
  placeDefault,
  placeOf,
  providerOf,
  repositoryItems,
  repositoryMode,
  type RepositoryItem,
  type RunsOn,
  type SettingsPort,
  type TrustMarks,
} from "@jrnxf/agents/chat/client"
import { useSuspenseQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { ShieldIcon, SquarePenIcon } from "lucide-react"
import * as React from "react"

import { protocolInfoQuery, protocolThreadsQuery } from "@/api/protocol-source"
import { ComposerShell } from "@/components/chat/composer"
import { PageHeader } from "@/components/page"
import { PlaceChip, RepositoryChip } from "@/components/thread/new-thread-chips"
import { Pick, handOffFirstMessage } from "@/components/thread/thread-composer"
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

import type { ChooseFolder } from "@/api/new-thread-ports"
import type { ProtocolClient } from "@/api/protocol-client"

/** The draft of the page. It stays when the owner leaves and comes back. */
let draft = ""

/** No host runner speaks the protocol yet (decision 0014, item 4). */
const HOST_SPEAKS = false

// oxlint-disable-next-line shadcn/no-arbitrary-values -- 15px, the prompt of the round 12 mock, between two steps of the scale
const promptClass = "text-[15px] font-semibold text-foreground"

/** The text of a refusal or a failed request. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : "The thread did not start."
}

export function ProtocolNewThreadPage({
  client,
  settings,
  trust,
  chooseFolder,
}: {
  client: ProtocolClient
  settings: SettingsPort
  trust: TrustMarks
  /** The folder dialog. Null: the window has none. */
  chooseFolder: ChooseFolder | null
}) {
  const { data: info } = useSuspenseQuery(protocolInfoQuery)
  const { data: summaries } = useSuspenseQuery(protocolThreadsQuery)
  const navigate = useNavigate()
  const saved = React.useSyncExternalStore(settings.subscribe, settings.read)

  const [text, setTextState] = React.useState(draft)
  const setText = (next: string) => {
    draft = next
    setTextState(next)
  }
  const listed = React.useMemo(() => repositoryItems(summaries), [summaries])
  // A folder that the dialog gave shows in the chip before a thread has it.
  const [picked, setPicked] = React.useState<RepositoryItem | null>(null)
  const items =
    picked === null || listed.some((i) => i.folder === picked.folder)
      ? listed
      : [picked, ...listed]
  const item =
    (picked === null
      ? null
      : (listed.find((i) => i.folder === picked.folder) ?? picked)) ??
    listed[0] ??
    null
  const [model, setModel] = React.useState(DEFAULT_MODEL)
  const provider = providerOf(model)
  const [pickedMode, setPickedMode] = React.useState<string | null>(null)
  const mode =
    pickedMode ?? repositoryMode(saved, item?.repository, provider) ?? null
  const [pickedPlace, setPickedPlace] = React.useState<RunsOn | null>(null)
  const place =
    pickedPlace ?? placeDefault(saved, item?.repository, HOST_SPEAKS)
  const places: RunsOn[] = HOST_SPEAKS ? ["mac", "host"] : ["mac"]

  const [asking, setAsking] = React.useState(false)
  const [sending, setSending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const field = React.useRef<HTMLTextAreaElement>(null)

  const runner = info?.id ?? null
  const empty = text.trim() === ""
  const ready = item !== null && runner !== null && !sending

  async function start() {
    if (item === null || runner === null || empty) return
    const command = createCommand({
      runner,
      place: placeOf(item),
      model,
      mode,
      text,
    })
    setSending(true)
    setError(null)
    try {
      const receipt = await client.command(command)
      if (receipt.state === "refused") {
        setError(receipt.reason.message)
        return
      }
    } catch (failure) {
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
    }
    field.current?.focus()
  }

  const modePick = newThreadModePick(provider, mode)
  const modelPick = newThreadModelPick(model)

  return (
    <div data-screen="new-thread" className="flex h-full min-h-0 flex-col">
      <PageHeader title="New thread" />
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-1 items-center justify-center px-6">
          <div className="flex flex-col items-center gap-1.5 text-center text-ui text-muted-foreground">
            <SquarePenIcon aria-hidden className="size-5.5" />
            <h2 className={promptClass}>What should the agent do?</h2>
            <p>Pick a repository and where it runs, under the field.</p>
          </div>
        </div>
        <div
          data-slot="new-thread-composer"
          className="mx-auto flex w-full max-w-[580px] flex-col gap-2 px-5 pb-4.5"
        >
          <ComposerShell
            value={text}
            onChange={(event) => setText(event.target.value)}
            onSubmit={submit}
            placeholder="Describe the task"
            label="Task"
            empty={empty}
            send={{ pending: sending, ready }}
            className="*:data-[slot=input-group]:rounded-lg"
            textarea={{
              ref: field,
              className: "min-h-15.25",
              autoFocus: true,
            }}
            tools={
              <>
                <RepositoryChip
                  items={items}
                  value={item}
                  onPick={(next) => {
                    setPicked(next)
                    setPickedPlace(null)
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
              <>
                <Pick
                  pick={modePick}
                  label="Mode"
                  icon={<ShieldIcon className="size-3.5" />}
                  onPick={setPickedMode}
                />
                <Pick pick={modelPick} label="Model" onPick={setModel} />
              </>
            }
            error={error}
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
