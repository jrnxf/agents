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
      <HandoffForm key={dialog.opened} offer={shown} close={dialog.close} />
    </Dialog>
  )
}

function HandoffForm({
  offer,
  close,
}: {
  offer: HandoffOffer
  close: () => void
}) {
  const navigate = useNavigate()
  const start = useStartRun()
  const { handoff, from } = offer
  const target = useAgents().data?.find(
    (entry) => entry.kind === "agent" && entry.id === handoff.agentId,
  )
  const manual =
    target?.kind === "agent"
      ? target.triggers.find((trigger) => trigger.kind === "manual")
      : undefined
  const [task, setTask] = React.useState(handoff.task)
  const taskRef = React.useRef<HTMLTextAreaElement>(null)

  // A refusal of the task shows at the field. Other failures show below.
  const refused =
    start.error instanceof ApiRequestError && start.error.status === 400
  const fieldError = refused ? start.error?.message : undefined
  const otherError = refused ? undefined : start.error?.message

  const submit = () => {
    if (start.isPending) return
    const text = task.trim()
    start.mutate(
      {
        agentId: handoff.agentId,
        ...(text ? { input: text } : {}),
        // The new run works on the repository that the source run named.
        ...(handoff.repository === null
          ? {}
          : { repository: handoff.repository }),
        // The new run names this run, and its prompt says that the task
        // came from a suggestion of it (M4 6.16).
        handoffFrom: from.runId,
      },
      {
        onSuccess: ({ run }) => {
          close()
          void navigate({ to: "/runs/$runId", params: { runId: run.id } })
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
          {handoff.repository === null ? (
            "A new chat starts with the task below."
          ) : (
            <>
              A new chat starts in{" "}
              <span className="font-mono text-foreground">
                {handoff.repository}
              </span>
              .
            </>
          )}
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
          <Button type="submit" size="sm" disabled={start.isPending}>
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
