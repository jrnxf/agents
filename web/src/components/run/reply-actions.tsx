import { BanIcon, RotateCcwIcon, TriangleAlertIcon } from "lucide-react"

import { useRunControls } from "./controls"
import { EndMark } from "./end-card"
import { MessageAction } from "@/components/ai/message"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { ApiRun } from "@platform/http/api-types"

import type { StartDialogApi } from "@/app/start-dialog-state"

/**
 * The buttons of a run beside the copy button of its last reply: Run again
 * opens the start form of the agent.
 */
export function ReplyActions({
  run,
  start,
  docked,
}: {
  run: ApiRun
  /** Null on a screen with no start dialog. */
  start: StartDialogApi | null
  /** A phone shows Run again in the dock of the run, so not here too. */
  docked: boolean
}) {
  if (start === null) return null
  return (
    <MessageAction
      tooltip="Run again"
      size="icon-xs"
      className={cn(docked && "max-md:hidden")}
      // A text input opens filled in. Other input stays with the form.
      onClick={() =>
        start.openFor(
          run.agentId,
          typeof run.input === "string" ? run.input : undefined,
        )
      }
    >
      <RotateCcwIcon />
    </MessageAction>
  )
}

/** "12:49": the wall clock of a time, for the end line. */
function clockOf(at: string | null): string | null {
  if (at === null) return null
  return new Date(at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  })
}

/** True for a run that ends with a line of its own: see RunEnd. */
export function endsWithMark(run: ApiRun): boolean {
  return (
    run.state === "cancelled" ||
    (run.state === "failed" && run.failureKind === "result")
  )
}

/**
 * The line at the end of a run that ended with no card of its own: a
 * cancelled run, or a run with no result that fits its schema. Null for
 * any other run.
 */
export function RunEnd({
  run,
  lead,
  start,
}: {
  run: ApiRun
  /** "You cancelled the run at step 2". */
  lead: string
  start: StartDialogApi | null
}) {
  const controls = useRunControls()
  if (run.state === "cancelled") {
    const at = clockOf(run.endedAt)
    return (
      <EndMark
        slot="run-end"
        icon={<BanIcon />}
        tone="plain"
        buttons={
          start !== null && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                start.openFor(
                  run.agentId,
                  typeof run.input === "string" ? run.input : undefined,
                )
              }
            >
              <RotateCcwIcon />
              Run again
            </Button>
          )
        }
      >
        {at === null ? lead : `${lead} · ${at}`}
      </EndMark>
    )
  }
  if (run.state === "failed" && run.failureKind === "result") {
    return (
      <EndMark
        slot="run-end"
        icon={<TriangleAlertIcon />}
        tone="held"
        buttons={
          <Button
            size="sm"
            variant="outline"
            disabled={controls.retrying !== null}
            onClick={() => controls.retry("start")}
          >
            <RotateCcwIcon />
            Retry
          </Button>
        }
      >
        The run ended with no result. The agent gave a reason, but no result
        that fits its schema.
      </EndMark>
    )
  }
  return null
}
