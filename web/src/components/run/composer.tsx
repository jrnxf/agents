import * as React from "react"
import {
  ArrowUpIcon,
  CornerDownLeftIcon,
  SquareIcon,
  XIcon,
} from "lucide-react"

import type { RunView as RunStream } from "@/api/sse"
import { useCancelRun, useRemoveSteer, useSteerRun } from "@/api/queries"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import { useRunControls } from "./controls"

/**
 * Custom: one message that waits for the model. AI Elements "Queue" is the
 * todo list of the agent, so it does not fit.
 */
function QueuedLine({
  label,
  text,
  onRemove,
  removing,
}: {
  label: string
  text: string
  /** Not set for a message that cannot be taken back. */
  onRemove?: () => void
  removing?: boolean
}) {
  return (
    <div className="flex min-h-6 items-center gap-2">
      <span
        data-slot="queued-steer"
        className="flex min-w-0 flex-1 items-center gap-2 text-xs font-normal text-muted-foreground"
      >
        <CornerDownLeftIcon className="size-3.5 shrink-0" />
        <span className="shrink-0">{label}</span>
        <span className="truncate text-foreground">"{text}"</span>
      </span>
      {onRemove && (
        <InputGroupButton
          size="icon-xs"
          aria-label="Remove the queued message"
          title="Remove the queued message"
          // Not `disabled`: Input Group fades as a whole around a disabled
          // control.
          aria-disabled={removing}
          className="aria-disabled:pointer-events-none aria-disabled:opacity-40"
          onClick={removing ? undefined : onRemove}
        >
          <XIcon />
        </InputGroupButton>
      )}
    </div>
  )
}

/**
 * The steer composer. AI Elements: Prompt Input, on Input Group. A message
 * for a running run is a steer: it waits in the line above the field until
 * the model reads it, and the owner can take it back. A message for a waiting
 * run is a note for the coming answer. The submit button is Stop while the
 * run is live and the field is empty.
 */
export function Composer({
  runId,
  state,
  view,
}: {
  runId: string
  state: "running" | "waiting"
  view: RunStream
}) {
  const waiting = state === "waiting"
  const cancel = useCancelRun(runId)
  const steer = useSteerRun(runId)
  const remove = useRemoveSteer(runId)
  const { draft: text, setDraft: setText } = useRunControls()
  const empty = text.trim() === ""
  const stop = !waiting && empty
  // The button has nothing to do: no text to send, or its request is on its
  // way.
  const idle = stop ? cancel.isPending : steer.isPending || empty
  // A steer shows here until the model reads it. A note shows until the
  // answer takes it.
  const steers = view.steers.filter((s) => s.status === "queued")
  // The model reads a steer at its next call, which starts the next step.
  const nextStep = (view.steps.at(-1)?.step ?? 0) + 1
  const error = steer.error ?? remove.error

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const message = text.trim()
    if (message === "" || steer.isPending) return
    steer.mutate({ text: message }, { onSuccess: () => setText("") })
  }

  return (
    <form onSubmit={submit}>
      <InputGroup className="rounded-xl bg-card shadow-xs">
        {(steers.length > 0 || view.notes.length > 0) && (
          <InputGroupAddon
            align="block-start"
            className="flex-col items-stretch justify-start gap-1 border-b px-3 py-2"
          >
            {steers.map((item) => (
              <QueuedLine
                key={item.id}
                label={`Queued for step ${nextStep}`}
                text={item.text}
                removing={remove.isPending && remove.variables === item.id}
                onRemove={() => remove.mutate(item.id)}
              />
            ))}
            {/* The service keeps a note until the answer, so it has no
                remove control. */}
            {view.notes.map((item) => (
              <QueuedLine
                key={item.id}
                label="Note for your answer"
                text={item.text}
              />
            ))}
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          rows={1}
          name="steer"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends. Shift+Enter makes a new line, and an IME keeps
            // its Enter to finish a word.
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            ) {
              return
            }
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
          aria-label={waiting ? "Note for your answer" : "Steer the run"}
          placeholder={
            waiting
              ? "Add a note. It goes with your answer."
              : "Steer the run. The agent reads your message at its next step."
          }
          className="min-h-9 px-3 pt-2.5 pb-1 text-sm"
        />
        <InputGroupAddon align="block-end" className="px-2 pt-0.5 pb-2">
          <span className="hidden items-center gap-1.5 pl-1 text-[0.6875rem] font-normal text-muted-foreground @md/composer:flex">
            <Kbd>Enter</Kbd> sends
            <span className="text-muted-foreground/40">·</span>
            <Kbd>Shift</Kbd>
            <Kbd>Enter</Kbd> new line
          </span>
          <InputGroupButton
            type={stop ? "button" : "submit"}
            size="icon-sm"
            variant={stop ? "outline" : "default"}
            // Not `disabled`: Input Group fades as a whole around a disabled
            // control, and the field must stay clear to read.
            className="ml-auto size-7 rounded-full aria-disabled:pointer-events-none aria-disabled:opacity-40"
            aria-disabled={idle}
            onClick={stop && !idle ? () => cancel.mutate() : undefined}
            aria-label={stop ? "Cancel the run" : "Send"}
            title={stop ? "Cancel the run" : "Send"}
          >
            {stop ? (
              <SquareIcon className="size-3 fill-current" />
            ) : (
              <ArrowUpIcon />
            )}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {error !== null && (
        <p role="alert" className="mt-1.5 px-1 text-xs text-destructive">
          {error.message}
        </p>
      )}
    </form>
  )
}
