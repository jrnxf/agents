// Settings → Hub of the shell (sign-in spec 5.7 and 5.11, issue 11). With no
// hub: "Pair a hub", with the URL of the hub and the pairing code, and a
// pasted link fills both. The app reads the name of the hub first and asks
// "Pair with <name>?", then pairs this Mac and its runner in one step. With
// a hub: its name and URL, the state of this Mac and of its runner, and
// "Leave the hub". The main process keeps the credential: no answer here
// holds it. The browser app hides the group.
import { Field } from "@base-ui/react/field"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { hubStatus, originOf, splitPairLink } from "@/api/hub-view"
import { syncHubSource } from "@/api/thread-sources"
import { useHubRefusedDevice } from "@/app/thread-list"
import {
  SettingRow,
  SettingRowSkeleton,
  SettingsGroup,
} from "@/components/settings-row"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { shell } from "@/lib/shell"

import type { HubState, ShellApi } from "../../../desktop/contract"

const hubKey = ["shell-hub"] as const

/**
 * How often the screen reads the hub state again. The runner line and a
 * refusal of the hub change with no event to the window, and each read is
 * one call to the main process and one to the runner socket.
 */
const HUB_POLL_MS = 5_000

/** The line of a call of the main process that threw. */
const CALL_FAILED = "The app could not reach the hub. Try again."

/** The Hub group of Settings, in the shell only. */
export function HubSettings() {
  if (shell === undefined) return null
  return (
    <SettingsGroup label="Hub" data-slot="hub">
      <HubRows api={shell} />
    </SettingsGroup>
  )
}

function HubRows({ api }: { api: ShellApi }) {
  const client = useQueryClient()
  const { data, isError, refetch } = useQuery({
    queryKey: hubKey,
    // An old or a stub shell can answer with nothing: no hub then.
    queryFn: async (): Promise<HubState> =>
      (await api.getHub()) ?? { state: "none", runner: { state: "none" } },
    refetchInterval: HUB_POLL_MS,
  })
  const listRefused = useHubRefusedDevice()
  // "Pair again" opens the form over a paired hub, with its URL.
  const [again, setAgain] = React.useState<string | null>(null)
  // After a pairing, the hub source of the thread list still says refused
  // until `syncHubSource` starts it again. Its refusal counts once it has
  // cleared.
  const [repaired, setRepaired] = React.useState(false)
  if (repaired && !listRefused) setRepaired(false)

  const show = async (hub: HubState) => {
    // A read of the poll that left before the change must not land after it.
    await client.cancelQueries({ queryKey: hubKey })
    client.setQueryData(hubKey, hub)
    // The thread lists add or drop the hub source with no reload.
    void syncHubSource()
  }

  if (data === undefined && isError) {
    return (
      <SettingRow
        data-slot="hub-failed"
        title="The hub state did not load"
        description={
          <span role="alert" className="text-destructive">
            The app did not answer. Try again.
          </span>
        }
      >
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </SettingRow>
    )
  }
  if (data === undefined) {
    return (
      <div data-slot="hub-skeleton" aria-hidden>
        <SettingRowSkeleton />
        <SettingRowSkeleton />
      </div>
    )
  }
  if (data.state === "none" || again !== null) {
    return (
      <PairHubForm
        api={api}
        initialUrl={again ?? ""}
        onPaired={(hub) => {
          setAgain(null)
          setRepaired(listRefused)
          void show(hub)
        }}
        {...(again === null ? {} : { onCancel: () => setAgain(null) })}
      />
    )
  }
  const status = hubStatus(data, listRefused && !repaired)
  return (
    <>
      <SettingRow
        data-slot="hub-row"
        title={data.hub.name}
        description={<span className="break-all">{data.url}</span>}
      >
        <LeaveButton
          api={api}
          name={data.hub.name}
          onLeft={(hub) => void show(hub)}
        />
      </SettingRow>
      <SettingRow
        data-slot="hub-status"
        data-state={status.problem ? "problem" : "ok"}
        title="This Mac and its runner"
        description={
          <span
            role={status.problem ? "alert" : undefined}
            className={status.problem ? "text-destructive" : undefined}
          >
            {status.line}
          </span>
        }
      >
        {status.pairAgain && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setAgain(data.url)}
          >
            Pair again
          </Button>
        )}
      </SettingRow>
    </>
  )
}

type Step =
  | { step: "edit" }
  | { step: "reading" }
  | { step: "confirm"; name: string; origin: string }
  | { step: "pairing"; name: string; origin: string }

/**
 * The form of a pairing. The code stays in its own field until the redeem,
 * and the form forgets it after: no other part of the screen shows it.
 */
function PairHubForm({
  api,
  initialUrl,
  onPaired,
  onCancel,
}: {
  api: ShellApi
  initialUrl: string
  onPaired: (hub: HubState) => void
  onCancel?: () => void
}) {
  const [url, setUrl] = React.useState(initialUrl)
  const [code, setCode] = React.useState("")
  const [step, setStep] = React.useState<Step>({ step: "edit" })
  const [error, setError] = React.useState<string | null>(null)
  const codeField = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    // "Pair again" keeps the URL, so the code is what the owner types next.
    if (initialUrl !== "") codeField.current?.focus()
  }, [initialUrl])

  /**
   * A pasted link fills both fields, in either field. Only a paste: a link
   * typed one key at a time is not split at its first `#`.
   */
  const take = (value: string, field: "url" | "code") => {
    setError(null)
    const before = field === "url" ? url : code
    const link = value.length - before.length > 1 ? splitPairLink(value) : null
    if (link !== null) {
      setUrl(link.url)
      setCode(link.code)
      return
    }
    if (field === "url") setUrl(value)
    else setCode(value)
  }

  const read = async () => {
    setStep({ step: "reading" })
    setError(null)
    try {
      const answer = await api.readHub(url.trim())
      if (answer.ok) {
        setStep({
          step: "confirm",
          name: answer.hub.name,
          origin: originOf(url.trim()),
        })
      } else {
        setError(answer.message)
        setStep({ step: "edit" })
      }
    } catch (caught) {
      console.warn(`[hub] could not read the hub: ${String(caught)}`)
      setError(CALL_FAILED)
      setStep({ step: "edit" })
    }
  }

  const pair = async (name: string, origin: string) => {
    setStep({ step: "pairing", name, origin })
    try {
      // The origin that the owner saw in "Pair with <name>?".
      const answer = await api.pairHub(origin, code.trim())
      if (!answer.ok) {
        setError(answer.message)
        setStep({ step: "edit" })
        return
      }
      setCode("")
      if (answer.runner !== undefined) {
        toast.add({
          title: "The runner did not pair.",
          description: answer.runner.message,
          timeout: 8_000,
        })
      }
      onPaired(answer.hub)
    } catch (caught) {
      console.warn(`[hub] could not pair: ${String(caught)}`)
      setError(CALL_FAILED)
      setStep({ step: "edit" })
    }
  }

  if (step.step === "confirm" || step.step === "pairing") {
    const pairing = step.step === "pairing"
    return (
      <SettingRow
        data-slot="hub-confirm"
        title={`Pair with ${step.name}?`}
        description={<span className="break-all">{step.origin}</span>}
      >
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={pairing}
            onClick={() => setStep({ step: "edit" })}
          >
            Back
          </Button>
          <Button
            size="sm"
            disabled={pairing}
            onClick={() => void pair(step.name, step.origin)}
          >
            {pairing && <Spinner />}
            Pair
          </Button>
        </div>
      </SettingRow>
    )
  }

  const reading = step.step === "reading"
  const ready = url.trim() !== "" && code.trim() !== "" && !reading
  return (
    <form
      data-slot="hub-pair-form"
      // The app checks the URL and says what is wrong, not the browser.
      noValidate
      className="flex flex-col gap-3 py-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (ready) void read()
      }}
    >
      <div className="flex flex-col gap-0.5">
        <p className="text-ui leading-5 font-medium">Pair a hub</p>
        <p className="text-xs leading-4.5 text-muted-foreground">
          Paste the pairing link from another device, or from{" "}
          <code className="font-mono">tiller pair</code> on the host.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-[3fr_2fr]">
        <Field.Root className="flex min-w-0 flex-col gap-1.5">
          <Field.Label className="text-xs leading-4 font-medium">
            Hub URL
          </Field.Label>
          <Input
            name="hub-url"
            data-slot="hub-url"
            type="url"
            inputMode="url"
            value={url}
            onChange={(event) => take(event.target.value, "url")}
            placeholder="https://hub.example.com"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={reading}
          />
        </Field.Root>
        <Field.Root className="flex min-w-0 flex-col gap-1.5">
          <Field.Label className="text-xs leading-4 font-medium">
            Pairing code
          </Field.Label>
          <Input
            ref={codeField}
            name="hub-code"
            data-slot="hub-code"
            value={code}
            onChange={(event) => take(event.target.value, "code")}
            placeholder="K7M2-9QXA-P4TB"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            disabled={reading}
          />
        </Field.Root>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {error !== null && (
          <p
            role="alert"
            data-slot="hub-pair-error"
            className="mr-auto text-ui leading-5 text-destructive"
          >
            {error}
          </p>
        )}
        {onCancel !== undefined && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={reading}
            onClick={onCancel}
          >
            Cancel
          </Button>
        )}
        <Button type="submit" size="sm" disabled={!ready}>
          {reading && <Spinner />}
          Continue
        </Button>
      </div>
    </form>
  )
}

/** "Leave the hub": this Mac and its runner stop reading the hub. */
function LeaveButton({
  api,
  name,
  onLeft,
}: {
  api: ShellApi
  name: string
  onLeft: (hub: HubState) => void
}) {
  const [confirming, setConfirming] = React.useState(false)
  const [sending, setSending] = React.useState(false)
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={sending}
        onClick={() => setConfirming(true)}
      >
        {sending && <Spinner />}
        Leave the hub…
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-slot="hub-leave-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Leave {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This Mac and its runner stop reading the hub. The threads of this
              Mac stay.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirming(false)
                setSending(true)
                api
                  .leaveHub()
                  .then((hub) => {
                    if (!hub.hubRemoved) {
                      toast.add({
                        title: "The hub may still list this Mac.",
                        description:
                          "Remove it in Settings → Devices on another device.",
                        timeout: 8_000,
                      })
                    }
                    onLeft(hub)
                  })
                  .catch((caught: unknown) => {
                    console.warn(`[hub] could not leave: ${String(caught)}`)
                    toast.add({
                      title: "This Mac did not leave the hub.",
                      description: "Try again.",
                      timeout: 8_000,
                    })
                  })
                  .finally(() => setSending(false))
              }}
            >
              Leave the hub
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
