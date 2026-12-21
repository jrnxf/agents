// Two lines of the conversation (thread screens spec 5.9 and 5.10, issue
// 07): the line of a turn that a restart of the runner cut, and the
// delivery line under a message that this device sent through the mailbox
// of the hub. The view models (`cutLineOf` and `deliveryOf` of
// `chat/client`) give the data. This file draws it and runs its actions.
import {
  resetClockTime,
  type CutLine,
  type Delivery,
} from "@jrnxf/agents/chat/client"
import {
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  RotateCwIcon,
  SendIcon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import { useThreadActions } from "./thread-actions"
import { useConversationFollow } from "@/components/ai/conversation"
import { Button } from "@/components/ui/button"
import { isTextTarget } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

/**
 * The line of a cut turn, in place of its answer. A turn that waits for the
 * owner gives the composer the focus once, when the line is the last part
 * of the conversation: not while the owner writes in another field, and not
 * when the owner scrolled up (spec 5.9). The owner types to continue, so
 * the line has no button. "Retry" sends `turn.retry`.
 */
export function CutTurnLine({ turn, line }: { turn: string; line: CutLine }) {
  const actions = useThreadActions()
  const follow = useConversationFollow()
  const [retrying, setRetrying] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  // The hub keeps the retry in its mailbox: the Mac sleeps.
  const [held, setHeld] = React.useState(false)

  React.useEffect(() => {
    if (line.action !== "focus" || actions === null) return
    if (actions.focused.has(turn)) return
    if (follow !== null && follow.current !== "end") return
    const field = actions.field.current
    if (field === null) return
    // The owner writes in another field.
    const active = document.activeElement
    if (active !== field && isTextTarget(active)) return
    actions.focused.add(turn)
    field.focus({ preventScroll: true })
  }, [actions, follow, line.action, turn])

  async function retry() {
    if (actions === null) return
    setRetrying(true)
    setError(null)
    setHeld(false)
    try {
      const answer = await actions.client.command({
        type: "turn.retry",
        id: crypto.randomUUID(),
        thread: actions.threadId,
      })
      // An accepted retry starts a turn, and this line stops being the
      // last. Until then the button stays busy.
      if (answer.state === "refused") {
        setRetrying(false)
        setError(answer.reason.message)
      } else if (answer.state === "waiting") {
        setRetrying(false)
        setHeld(true)
      }
    } catch (failure) {
      setRetrying(false)
      setError(
        failure instanceof Error ? failure.message : "The retry did not go.",
      )
    }
  }

  return (
    <div data-slot="thread-cut-line" data-subtype={line.subtype}>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <RotateCwIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0">
          {line.text}
          {line.queue !== null && ` ${line.queue}`}
        </span>
        {line.action === "retry" && actions !== null && (
          <Button
            size="xs"
            variant="outline"
            className="ml-1 shrink-0"
            disabled={retrying}
            onClick={() => void retry()}
          >
            Retry
          </Button>
        )}
      </p>
      {held && error === null && (
        <p className="mt-1 flex items-center gap-1.5 pl-5 text-xs text-muted-foreground">
          <ClockIcon aria-hidden className="size-3 shrink-0" />
          Waiting for the Mac
        </p>
      )}
      {error !== null && (
        <p role="alert" className="mt-1 pl-5 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

const deliveryIcons: Record<Delivery["kind"], LucideIcon> = {
  waiting: ClockIcon,
  sent: SendIcon,
  taken: CheckIcon,
  refused: CircleAlertIcon,
}

/** "Take back" of a waiting command, or "Remove" of a refused one. */
export type DeliveryAction = {
  label: string
  run: () => void
  pending: boolean
}

/**
 * The delivery line under a message that this device sent, as round 12
 * draws it: small, to the right, close under the message.
 */
export function DeliveryLine({
  delivery,
  action,
  className,
}: {
  delivery: Delivery
  action?: DeliveryAction | undefined
  className?: string
}) {
  const Icon = deliveryIcons[delivery.kind]
  const refused = delivery.kind === "refused"
  return (
    <p
      data-slot="thread-delivery"
      data-kind={delivery.kind}
      {...(refused ? { role: "alert" } : {})}
      className={cn(
        "flex items-center gap-1.25 self-end meta-size",
        refused ? "text-destructive" : "text-muted-foreground",
        className,
      )}
    >
      <Icon aria-hidden className="size-2.75 shrink-0" />
      <span className="min-w-0">{delivery.text}</span>
      {delivery.kind === "taken" && delivery.at !== null && (
        <span className="num">{resetClockTime(delivery.at / 1000)}</span>
      )}
      {action !== undefined && (
        // A text action at the size of the line, so the line ends flush
        // with the bubble, as round 12 draws the line.
        <button
          type="button"
          className={cn(
            "ml-1 rounded-sm font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
            !refused && "text-foreground",
          )}
          disabled={action.pending}
          onClick={action.run}
        >
          {action.label}
        </button>
      )}
    </p>
  )
}
