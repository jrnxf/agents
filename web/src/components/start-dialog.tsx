import { useNavigate } from "@tanstack/react-router"
import { PlayIcon } from "lucide-react"
import * as React from "react"

import { ApiRequestError } from "@/api/client"
import { useAgents, useStartRun } from "@/api/queries"
import { startableAgents, toViewAgent } from "@/api/view"
import { useStartDialog } from "@/app/start-dialog-state"
import {
  FixedRepositoryField,
  RepositoryField,
  useRepositoryPick,
} from "@/components/repository-field"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Kbd } from "@/components/ui/kbd"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

/** Start a run by hand (spec 7). Only agents with a manual trigger show. */
export function StartDialog() {
  const navigate = useNavigate()
  const { state, close } = useStartDialog()
  const apiAgents = useAgents().data
  const agents = React.useMemo(
    () => startableAgents(apiAgents ?? []).map(toViewAgent),
    [apiAgents],
  )
  // A broken agent and a placeholder show after the agents, as disabled rows.
  const disabled = (apiAgents ?? []).flatMap((entry) => {
    if (entry.kind === "placeholder") {
      return [{ id: entry.id, why: "Not set up yet" }]
    }
    return entry.missingEnv &&
      entry.triggers.some((trigger) => trigger.kind === "manual")
      ? [
          {
            id: entry.id,
            why: `Broken. Not set: ${entry.missingEnv.join(", ")}`,
          },
        ]
      : []
  })
  const start = useStartRun()
  const first = agents[0]?.id ?? ""
  const wanted =
    state.agent !== null && agents.some((a) => a.id === state.agent)
  const [agentId, setAgentId] = React.useState(state.agent ?? first)
  const [input, setInput] = React.useState("")
  // True after a start with no repository picked.
  const [noRepository, setNoRepository] = React.useState(false)
  const agent = agents.find((a) => a.id === agentId) ?? agents[0]
  const agentEntry = apiAgents?.find(
    (entry) => entry.kind === "agent" && entry.id === agent?.id,
  )
  // An agent with a workspace and no fixed repository gets its repository
  // here, at each start (M4 6.15).
  const workspace = agentEntry?.kind === "agent" ? agentEntry.workspace : null
  const needsRepository = workspace !== null && workspace.repository === null
  // The list loads only while the form is open, for an agent that needs it.
  const repositoryPick = useRepositoryPick(
    needsRepository && state.open ? agent?.id : undefined,
  )
  const repositoryRef = React.useRef<HTMLInputElement>(null)
  // Reset the form when the dialog opens, or its agent changes while open.
  const openFor = state.open ? (wanted ? state.agent : first) : null
  const [seenOpenFor, setSeenOpenFor] = React.useState(openFor)
  if (seenOpenFor !== openFor) {
    setSeenOpenFor(openFor)
    if (openFor !== null) {
      setAgentId(openFor)
      setInput("")
      setNoRepository(false)
      repositoryPick.reset()
      start.reset()
    }
  }
  // A manual trigger with no input declared takes no text, and the service
  // refuses text for it.
  const takesInput = apiAgents?.some(
    (entry) =>
      entry.kind === "agent" &&
      entry.id === agent?.id &&
      entry.triggers.some(
        (trigger) => trigger.kind === "manual" && trigger.input !== null,
      ),
  )
  const inputRef = React.useRef<HTMLTextAreaElement>(null)
  if (!agent) return null

  // A refusal of the repository shows at the picker, and a refusal of the
  // input at its field. Other failures show below, and so does a refusal of
  // an agent that has no field to show it at.
  const repository = needsRepository ? repositoryPick.value : null
  const failure = start.error instanceof ApiRequestError ? start.error : null
  const atPicker =
    needsRepository &&
    failure !== null &&
    ((failure.status === 400 && /repositor/i.test(failure.message)) ||
      (repository !== null && failure.message.includes(repository)))
  const refused = failure !== null && failure.status === 400 && !atPicker
  const atField = refused && takesInput
  const fieldError = atField ? start.error?.message : undefined
  const repositoryError = noRepository
    ? "Pick a repository."
    : atPicker
      ? failure.message
      : undefined
  const otherError = atField || atPicker ? undefined : start.error?.message

  const submit = () => {
    // The picker has not shown yet, so the start waits for it.
    if (start.isPending || (needsRepository && repositoryPick.pending)) return
    if (needsRepository && repository === null) {
      setNoRepository(true)
      repositoryRef.current?.focus()
      return
    }
    const text = takesInput ? input.trim() : ""
    start.mutate(
      {
        agentId: agent.id,
        ...(text ? { input: text } : {}),
        ...(repository === null ? {} : { repository }),
      },
      {
        onSuccess: ({ run }) => {
          close()
          void navigate({
            to: "/threads/$threadId",
            params: { threadId: run.chain },
          })
        },
      },
    )
  }
  return (
    <Dialog
      open={state.open}
      onOpenChange={(open) => !open && close()}
      modal="trap-focus"
    >
      <DialogContent
        initialFocus={inputRef}
        // The list of agents can be taller than the screen. The header and
        // the footer stay, and the body scrolls.
        className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 p-0 sm:max-w-md"
        data-slot="start-dialog"
      >
        <DialogHeader className="px-5 pt-5 pb-4">
          <DialogTitle>Start a run</DialogTitle>
          <DialogDescription>
            Pick an agent and give it its input. The run starts at once.
          </DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-5">
            {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- the radios inside take the focus */}
            <div
              role="radiogroup"
              aria-label="Agent"
              className="grid grid-cols-1 gap-1.5"
              onKeyDown={(e) => {
                // The arrow keys move the choice, and the end keys go to the
                // first and the last agent. The choice has the one tab stop.
                const keys: Record<string, number> = {
                  ArrowDown: 1,
                  ArrowRight: 1,
                  ArrowUp: -1,
                  ArrowLeft: -1,
                }
                const step = keys[e.key]
                const to =
                  e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? agents.length - 1
                      : step === undefined
                        ? undefined
                        : (agents.findIndex((a) => a.id === agent.id) +
                            step +
                            agents.length) %
                          agents.length
                if (to === undefined) return
                const next = agents[to]
                if (next === undefined) return
                e.preventDefault()
                setAgentId(next.id)
                setNoRepository(false)
                start.reset()
                const radios = e.currentTarget.querySelectorAll<HTMLElement>(
                  "[role=radio]:not(:disabled)",
                )
                radios[to]?.focus()
              }}
            >
              {agents.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={a.id === agent.id}
                  tabIndex={a.id === agent.id ? 0 : -1}
                  onClick={() => {
                    setAgentId(a.id)
                    setNoRepository(false)
                    start.reset()
                  }}
                  className={cn(
                    "flex items-center gap-3 rounded-lg border px-3 py-2 text-left text-[0.8125rem] leading-5 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                    a.id === agent.id
                      ? "border-foreground/40 bg-selected"
                      : "hover:bg-muted/60",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                      a.id === agent.id
                        ? "border-primary bg-primary"
                        : "border-foreground/30",
                    )}
                  >
                    {a.id === agent.id && (
                      <span className="size-1.5 rounded-full bg-primary-foreground" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="font-mono text-[0.8125rem] font-medium text-foreground">
                      {a.id}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {a.blurb}
                    </span>
                  </span>
                  <span className="text-right text-xs text-muted-foreground num">
                    {a.pool === "plan" ? "Plan limits" : "API credits"}
                    <span className="block">{a.model}</span>
                  </span>
                </button>
              ))}
              {disabled.map((row) => (
                // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- its text is the agent id and the reason
                <button
                  key={row.id}
                  type="button"
                  role="radio"
                  aria-checked={false}
                  disabled
                  className="flex items-center gap-3 rounded-lg border px-3 py-2 text-left text-[0.8125rem] leading-5 opacity-50"
                >
                  <span className="flex size-3.5 shrink-0 rounded-full border border-foreground/30" />
                  <span className="min-w-0 flex-1">
                    <span className="font-mono text-[0.8125rem] font-medium text-foreground">
                      {row.id}
                    </span>
                    <span className="block text-xs wrap-anywhere text-muted-foreground">
                      {row.why}
                    </span>
                  </span>
                </button>
              ))}
            </div>
            {needsRepository && workspace !== null && (
              <RepositoryField
                pick={repositoryPick}
                cap={workspace.maxNetwork}
                error={repositoryError}
                inputRef={repositoryRef}
                onPick={() => {
                  setNoRepository(false)
                  if (start.isError) start.reset()
                }}
              />
            )}
            {workspace !== null && workspace.repository !== null && (
              // A fixed repository does not change, but its level does.
              <FixedRepositoryField
                name={workspace.repository}
                cap={workspace.maxNetwork}
                enabled={state.open}
              />
            )}
            {takesInput && (
              <div className="grid gap-1.5">
                <Label htmlFor="start-input" className="text-[0.8125rem]">
                  {agent.input.label}
                  {!agent.input.required && (
                    <span className="font-normal text-muted-foreground">
                      optional
                    </span>
                  )}
                </Label>
                <Textarea
                  id="start-input"
                  ref={inputRef}
                  rows={3}
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value)
                    if (start.isError) start.reset()
                  }}
                  // Enter sends the input, and Shift+Enter adds a line.
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault()
                      submit()
                    }
                  }}
                  aria-invalid={fieldError !== undefined}
                  aria-describedby={
                    fieldError === undefined ? undefined : "start-input-error"
                  }
                  placeholder={agent.input.placeholder}
                  className="min-h-20 resize-none text-sm"
                />
                {/* The live region stays in the page, so a new message is read. */}
                <p
                  id="start-input-error"
                  role="alert"
                  className="text-xs leading-5 text-destructive empty:hidden"
                >
                  {fieldError}
                </p>
              </div>
            )}
            <div className="rounded-lg bg-muted/60 px-3 py-2 text-xs leading-5 text-muted-foreground num">
              {agent.pool === "plan"
                ? `Pays with plan limits. Budget: ${agent.budget}.`
                : `Pays with API credits. Budget: ${agent.budget}.`}
            </div>
            {otherError && (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {otherError}
              </p>
            )}
          </div>
          <DialogFooter className="mx-0 mb-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t bg-subtle px-5 py-3">
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={
                start.isPending || (needsRepository && repositoryPick.pending)
              }
            >
              <PlayIcon />
              Start run
              <Kbd className="ml-1 bg-primary-foreground/15 text-primary-foreground">
                ↵
              </Kbd>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
