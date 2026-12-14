import { Link, useNavigate } from "@tanstack/react-router"
import { WrenchIcon } from "lucide-react"
import * as React from "react"

import { ApiRequestError } from "@/api/client"
import { useAgents, useStartRun } from "@/api/queries"
import { budgetLine } from "@/api/view"
import {
  useOptionalHandoffDialog,
  type HandoffOffer,
} from "@/app/handoff-dialog-state"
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

/**
 * The button of a passed run that opens the start form of an agent, filled
 * in (M4 6.14). The agent can be the agent of the run (6.16). It shows
 * nothing outside the shell, such as on the phone approval screen.
 */
export function HandoffButton({
  offer,
  className,
  size = "sm",
}: {
  offer: HandoffOffer
  className?: string
  size?: "sm" | "default"
}) {
  const dialog = useOptionalHandoffDialog()
  if (dialog === null) return null
  return (
    <Button
      size={size}
      className={className}
      data-handoff={offer.handoff.agentId}
      onClick={() => dialog.open(offer)}
    >
      <WrenchIcon />
      {offer.handoff.label}
    </Button>
  )
}

/**
 * "Handed off as run #N", in place of the button of a taken offer (findings
 * spec 5.9). It links the run that took it.
 */
export function HandedOff({
  takenBy,
  className,
}: {
  takenBy: { runId: string; number: number }
  className?: string
}) {
  return (
    <Link
      to="/runs/$runId"
      params={{ runId: takenBy.runId }}
      data-handed-off={takenBy.runId}
      className={cn(
        "inline-flex items-center gap-1 rounded-md text-xs whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
    >
      <WrenchIcon aria-hidden className="size-3" />
      Handed off as run <span className="font-mono num">#{takenBy.number}</span>
    </Link>
  )
}

/**
 * Opens the form of an open offer once when the page came from a push with
 * `?handoff=open` (findings spec 5.9). `clear` then drops the parameter, so
 * a reload does not open it again.
 */
export function useOpenHandoffOnce(
  requested: boolean,
  offer: HandoffOffer | null,
  clear: () => void,
) {
  const dialog = useOptionalHandoffDialog()
  const done = React.useRef(false)
  React.useEffect(() => {
    if (!requested || done.current) return
    done.current = true
    if (dialog !== null && offer !== null && offer.handoff.state === "open") {
      dialog.open(offer)
    }
    clear()
  }, [requested, offer, dialog, clear])
}

/** The short start form that a hand-off opens. The shell mounts it once. */
export function HandoffDialog() {
  const dialog = useOptionalHandoffDialog()
  const offer = dialog?.offer ?? null
  // The last offer stays while the dialog closes, so the text does not go
  // blank during the close animation.
  const [shown, setShown] = React.useState(offer)
  if (offer !== null && offer !== shown) setShown(offer)
  if (dialog === null || shown === null) return null
  return (
    <Dialog
      open={offer !== null}
      onOpenChange={(open) => !open && dialog.close()}
      modal="trap-focus"
    >
      {/* A new form for each open, so an earlier edit or error does not stay. */}
      <HandoffForm
        key={dialog.opened}
        offer={shown}
        open={offer !== null}
        close={dialog.close}
      />
    </Dialog>
  )
}

function HandoffForm({
  offer,
  open,
  close,
}: {
  offer: HandoffOffer
  // False while the dialog closes. The form stays, but loads nothing.
  open: boolean
  close: () => void
}) {
  const navigate = useNavigate()
  const start = useStartRun()
  const { handoff, from } = offer
  const agents = useAgents()
  const target = agents.data?.find(
    (entry) => entry.kind === "agent" && entry.id === handoff.agentId,
  )
  const manual =
    target?.kind === "agent"
      ? target.triggers.find((trigger) => trigger.kind === "manual")
      : undefined
  const [task, setTask] = React.useState(handoff.task)
  const taskRef = React.useRef<HTMLTextAreaElement>(null)
  const repositoryRef = React.useRef<HTMLInputElement>(null)
  // True after a start with no repository picked.
  const [noRepository, setNoRepository] = React.useState(false)

  // A target with a workspace and no fixed repository gets the picker, with
  // the repository of the source run in it. The owner can change it (M4
  // 6.15). A fixed repository shows as a line that does not change.
  const workspace = target?.kind === "agent" ? target.workspace : null
  const fixed = workspace?.repository ?? null
  const needsRepository = workspace !== null && fixed === null
  const suggested = handoff.repository
  const pick = useRepositoryPick(
    needsRepository ? handoff.agentId : undefined,
    suggested ?? undefined,
    open,
  )
  // With no list, the start keeps the repository of the source run, as it
  // did before the picker. The route checks it.
  const repository = needsRepository
    ? (pick.value ?? (pick.list.isError ? suggested : null))
    : suggested
  // The suggestion is not in the list when the GitHub App does not reach it.
  const unreached =
    needsRepository &&
    suggested !== null &&
    pick.list.isSuccess &&
    !pick.list.data.some(
      (entry) => entry.name.toLowerCase() === suggested.toLowerCase(),
    )
  // The new run names the source run only on the repository that the source
  // run named, so its prompt stays true (6.16). On another one it is a
  // start of the owner, and the route takes no source run for it.
  const fromSource =
    suggested === null ||
    (repository !== null &&
      repository.toLowerCase() === suggested.toLowerCase())

  // A refusal of the repository shows at the picker, and a refusal of the
  // task at its field. Other failures show below.
  const failure = start.error instanceof ApiRequestError ? start.error : null
  const atPicker =
    needsRepository &&
    failure !== null &&
    ((failure.status === 400 && /repositor/i.test(failure.message)) ||
      (repository !== null && failure.message.includes(repository)))
  const refused = failure !== null && failure.status === 400 && !atPicker
  const fieldError = refused ? start.error?.message : undefined
  const repositoryError = noRepository
    ? "Pick a repository."
    : atPicker
      ? failure.message
      : undefined
  const otherError = refused || atPicker ? undefined : start.error?.message

  // The form does not know the target, or its picker has not shown yet.
  const waiting =
    start.isPending || agents.isPending || (needsRepository && pick.pending)

  const submit = () => {
    if (waiting) return
    if (needsRepository && repository === null) {
      setNoRepository(true)
      repositoryRef.current?.focus()
      return
    }
    const text = task.trim()
    start.mutate(
      {
        agentId: handoff.agentId,
        ...(text ? { input: text } : {}),
        ...(repository === null ? {} : { repository }),
        // The new run names this run, and its prompt says that the task
        // came from a suggestion of it (M4 6.16).
        ...(fromSource ? { handoffFrom: from.runId } : {}),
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
    <DialogContent
      initialFocus={taskRef}
      className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 p-0 sm:max-w-md"
      data-slot="handoff-dialog"
    >
      <DialogHeader className="px-5 pt-5 pb-4">
        <DialogTitle>
          {handoff.label} with{" "}
          <span className="font-mono">{handoff.agentId}</span>
        </DialogTitle>
        <DialogDescription>
          A new thread starts with the task below.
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
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs leading-5">
            <dt className="text-muted-foreground">From</dt>
            <dd>
              <Link
                to="/runs/$runId"
                params={{ runId: from.runId }}
                onClick={close}
                className="rounded-sm font-mono underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {from.agentId} run #{from.number}
              </Link>
            </dd>
            {target?.kind === "agent" && (
              <>
                <dt className="text-muted-foreground">Pays with</dt>
                <dd className="num">
                  {target.pool === "plan" ? "Plan limits" : "API credits"}
                  {" · "}
                  {budgetLine(target)}
                </dd>
              </>
            )}
          </dl>
          {needsRepository && workspace !== null && (
            <RepositoryField
              id="handoff-repository"
              pick={pick}
              cap={workspace.maxNetwork}
              error={repositoryError}
              inputRef={repositoryRef}
              note={
                repository !== null && !fromSource ? (
                  <p className="text-xs leading-5 text-muted-foreground">
                    The new run will not name {from.agentId} run #{from.number},
                    because that run suggested{" "}
                    <span className="font-mono text-foreground">
                      {suggested}
                    </span>
                    .
                  </p>
                ) : repository === null && unreached ? (
                  <p className="text-xs leading-5 text-muted-foreground">
                    {from.agentId} run #{from.number} suggested{" "}
                    <span className="font-mono text-foreground">
                      {suggested}
                    </span>
                    , but the GitHub App does not reach it.
                  </p>
                ) : null
              }
              onPick={() => {
                setNoRepository(false)
                if (start.isError) start.reset()
              }}
            />
          )}
          {workspace !== null && fixed !== null && (
            <FixedRepositoryField
              name={fixed}
              cap={workspace.maxNetwork}
              enabled={open}
            />
          )}
          <div className="grid gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <Label htmlFor="handoff-task" className="text-[0.8125rem]">
                {manual?.kind === "manual" && manual.input
                  ? manual.input.label
                  : "Task"}
              </Label>
              <span className="text-xs text-muted-foreground">
                You can edit it.
              </span>
            </div>
            <Textarea
              id="handoff-task"
              ref={taskRef}
              rows={8}
              value={task}
              onChange={(e) => {
                setTask(e.target.value)
                if (start.isError) start.reset()
              }}
              // Enter sends the task, and Shift+Enter adds a line, as in the
              // start form.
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
                fieldError === undefined ? undefined : "handoff-task-error"
              }
              className="max-h-[50dvh] min-h-32 text-sm"
            />
            <p
              id="handoff-task-error"
              role="alert"
              className="text-xs leading-5 text-destructive empty:hidden"
            >
              {fieldError}
            </p>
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
          <Button type="submit" size="sm" disabled={waiting}>
            <WrenchIcon />
            {handoff.label}
            <Kbd className="ml-1 bg-primary-foreground/15 text-primary-foreground">
              ↵
            </Kbd>
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  )
}
