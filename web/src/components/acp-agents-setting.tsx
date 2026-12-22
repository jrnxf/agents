// The Providers group of Settings (more drivers issue 11, spec 5.10): each
// ACP agent that the owner added, with its state and a Remove button, and
// the Add agent form. The runner checks an agent before the add answers, so
// the row shows the state of the check. The runner never gives back a value
// of the environment: the row shows only the names, masked.
import {
  parseAcpAgentDraft,
  type AcpAgentDraft,
} from "@jrnxf/agents/chat/client"
import { useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { sendAcpCommand, useAcpAgents } from "@/api/acp-agents"
import { SettingRow } from "@/components/settings-row"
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"

import type { ProviderInfo } from "@jrnxf/agents/chat/protocol"

/** The text under the environment field (issue 11). */
export const ENV_NOTE =
  "Stored as plain text on this Mac. Sign in through the agent when you can."

const MASK = "••••••"

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "The runner did not answer."
}

/** The command line of an agent, as a terminal takes it. */
function commandLine(agent: NonNullable<ProviderInfo["agent"]>): string {
  return [agent.command, ...agent.args]
    .map((part) => (/^[\w./:=@-]+$/.test(part) ? part : JSON.stringify(part)))
    .join(" ")
}

function AgentRow({ provider }: { provider: ProviderInfo }) {
  const client = useQueryClient()
  const [confirming, setConfirming] = React.useState(false)
  const [sending, setSending] = React.useState(false)
  const agent = provider.agent
  const remove = () => {
    setConfirming(false)
    setSending(true)
    sendAcpCommand(client, {
      id: crypto.randomUUID(),
      type: "acp_agent.remove",
      agent: provider.id,
    })
      .catch((error: unknown) => {
        toast.add({
          title: `${provider.label} was not removed.`,
          description: messageOf(error),
          timeout: 8_000,
        })
      })
      .finally(() => setSending(false))
  }
  return (
    <SettingRow
      data-slot="acp-agent"
      data-ready={provider.ready}
      title={provider.label}
      description={
        <>
          <span
            data-slot="acp-agent-state"
            className={
              provider.ready
                ? "block"
                : "line-clamp-4 block break-words whitespace-pre-wrap text-destructive"
            }
          >
            {provider.ready
              ? "Ready."
              : (provider.reason ?? "This agent is not ready.")}
          </span>
          {agent !== undefined && (
            <span className="mt-0.5 block font-mono break-all">
              {commandLine(agent)}
              {agent.env.map((name) => (
                <span key={name} className="block">
                  {name}={MASK}
                </span>
              ))}
            </span>
          )}
        </>
      }
    >
      <Button
        variant="outline"
        size="sm"
        disabled={sending}
        onClick={() => setConfirming(true)}
      >
        {sending && <Spinner />}
        Remove…
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-slot="acp-agent-remove-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {provider.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its threads keep their logs. The runner deletes its stored
              environment.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Remove agent
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingRow>
  )
}

const EMPTY_DRAFT: AcpAgentDraft = { name: "", command: "", args: "", env: "" }

type Fault = { field: keyof AcpAgentDraft | null; message: string }

/** One field of the form: its label, its control and the line under it. */
function Field({
  id,
  label,
  note,
  children,
}: {
  id: string
  label: string
  note?: string
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {note !== undefined && (
        <p id={`${id}-note`} className="text-xs text-muted-foreground">
          {note}
        </p>
      )}
    </div>
  )
}

function AddAgentForm({ onDone }: { onDone: () => void }) {
  const client = useQueryClient()
  const [draft, setDraft] = React.useState(EMPTY_DRAFT)
  const [fault, setFault] = React.useState<Fault | null>(null)
  const [sending, setSending] = React.useState(false)
  // One id for each draft: a second press after a failed send is a retry,
  // so the runner adds the agent one time (protocol rule 6).
  const [commandId, setCommandId] = React.useState(() => crypto.randomUUID())
  const props = (name: keyof AcpAgentDraft) => ({
    id: `acp-agent-${name}`,
    name,
    value: draft[name],
    disabled: sending,
    spellCheck: false,
    "aria-invalid": fault?.field === name ? true : undefined,
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      const value = event.target.value
      setCommandId(crypto.randomUUID())
      setFault(null)
      setDraft((before) => ({ ...before, [name]: value }))
    },
  })
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (sending) return
    const parsed = parseAcpAgentDraft(draft)
    if (!parsed.ok) {
      setFault({ field: parsed.field, message: parsed.message })
      return
    }
    setSending(true)
    sendAcpCommand(client, {
      id: commandId,
      type: "acp_agent.add",
      ...parsed.value,
    })
      .then((receipt) => {
        if (receipt.state === "refused") {
          setFault({ field: null, message: receipt.reason.message })
          return
        }
        onDone()
      })
      .catch((error: unknown) => {
        setFault({ field: null, message: messageOf(error) })
      })
      .finally(() => setSending(false))
  }
  return (
    <form
      data-slot="acp-agent-form"
      className="grid gap-4"
      onSubmit={submit}
      autoComplete="off"
    >
      <Field id="acp-agent-name" label="Name">
        <Input {...props("name")} placeholder="Gemini CLI" autoFocus />
      </Field>
      <Field
        id="acp-agent-command"
        label="Command"
        note="A name that the PATH finds, or the full path."
      >
        <Input
          {...props("command")}
          placeholder="gemini"
          aria-describedby="acp-agent-command-note"
        />
      </Field>
      <Field id="acp-agent-args" label="Arguments" note="One for each line.">
        <Textarea
          {...props("args")}
          placeholder="--acp"
          rows={2}
          aria-describedby="acp-agent-args-note"
        />
      </Field>
      <Field id="acp-agent-env" label="Environment" note={ENV_NOTE}>
        <Textarea
          {...props("env")}
          placeholder="NAME=value"
          rows={2}
          aria-describedby="acp-agent-env-note"
          data-1p-ignore
        />
      </Field>
      {fault !== null && (
        <p
          role="alert"
          data-slot="acp-agent-fault"
          className="text-xs break-words whitespace-pre-wrap text-destructive"
        >
          {fault.message}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={sending}>
          {sending && <Spinner />}
          Add agent
        </Button>
      </DialogFooter>
    </form>
  )
}

function AddAgentRow() {
  const [open, setOpen] = React.useState(false)
  return (
    <SettingRow
      data-slot="acp-agent-add"
      title="Add an agent"
      description="An agent that speaks the Agent Client Protocol, as Gemini CLI does."
    >
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Add agent…
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-slot="acp-agent-dialog">
          <DialogHeader>
            <DialogTitle>Add an agent</DialogTitle>
            <DialogDescription>
              The runner starts the command to check it. It downloads nothing.
            </DialogDescription>
          </DialogHeader>
          <AddAgentForm onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </SettingRow>
  )
}

/** The place of one agent row while the list loads. */
function AgentRowSkeleton() {
  return (
    <div
      aria-hidden
      className="flex min-h-13 items-center gap-4 py-2 not-first:border-t"
    >
      <div className="flex grow flex-col gap-1.5">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-3 w-48" />
      </div>
      <Skeleton className="h-7 w-24" />
    </div>
  )
}

/** The rows of the Providers group. */
export function AcpAgentsSetting() {
  const { data, isError } = useAcpAgents()
  return (
    <>
      {data === undefined && !isError ? (
        <AgentRowSkeleton />
      ) : (
        (data ?? []).map((provider) => (
          <AgentRow key={provider.id} provider={provider} />
        ))
      )}
      <AddAgentRow />
    </>
  )
}
