import { MessageCircleQuestionIcon, MessageCircleReplyIcon } from "lucide-react"
import * as React from "react"

import { useRunControls } from "./controls"
import { AnswerError } from "@/components/chat/approval-card"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

import type { StepApproval } from "@jrnxf/agents/chat/client"

import type { AnchorRef } from "@/components/chat/anchors"
import type { HostApprovalCard } from "@/components/chat/approval-card"

// The tool of a question of the agent to the owner (platform/tools/owner.ts).
const OWNER_ASK = "owner.ask"

/** True for a question of the agent to the owner. */
export function isOwnerQuestion(approval: Pick<StepApproval, "toolName">) {
  return approval.toolName === OWNER_ASK
}

/** The choices of a question, from the input of its call. */
export function choicesOf(approval: StepApproval): string[] {
  const choices = approval.input.choices
  if (!Array.isArray(choices)) return []
  return choices.filter(
    (choice): choice is string => typeof choice === "string",
  )
}

/**
 * The card of a question of the agent: the question, a button for each
 * choice, and a box for another answer. The answer goes to the agent as the
 * result of its call. Skip denies the call, so the agent hears that the
 * owner did not answer.
 */
function OwnerQuestionCard({
  approval,
  anchorRef,
}: {
  approval: StepApproval
  anchorRef?: AnchorRef
}) {
  const controls = useRunControls()
  const [text, setText] = React.useState("")
  const { id, state } = approval
  const choices = choicesOf(approval)
  const busy = controls.answering !== null
  const pending = state === "pending"
  const typed = text.trim()
  const send = (answer: string) => controls.answer(id, "approve", answer)
  return (
    <div
      data-slot="approval-card"
      data-approval-card
      data-approval-state={state}
      className="overflow-hidden rounded-xl border bg-card shadow-xs"
    >
      <div className="flex flex-col gap-1.5 px-4 pt-3.5 pb-3">
        <p className="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground">
          <MessageCircleQuestionIcon
            aria-hidden
            className={cn("size-3.5 shrink-0", pending && "text-attn")}
          />
          The agent asks you
        </p>
        <h3 className="text-base leading-snug font-medium text-pretty wrap-break-word whitespace-pre-wrap">
          {approval.question}
        </h3>
        {approval.reason && (
          <p className="text-ui leading-5 wrap-break-word text-muted-foreground">
            {approval.reason}
          </p>
        )}
      </div>
      {pending ? (
        <form
          ref={anchorRef}
          data-slot="approval-actions"
          className="flex flex-col gap-2.5 border-t bg-subtle px-3.5 py-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (typed !== "" && !busy) send(typed)
          }}
        >
          {choices.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {choices.map((choice) => (
                <Button
                  key={choice}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  className="h-auto min-h-7 max-w-full text-left whitespace-normal"
                  onClick={() => send(choice)}
                >
                  {choice}
                </Button>
              ))}
            </div>
          )}
          <Textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                // The Enter that ends a composition (an IME) only commits
                // the text.
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }
            }}
            placeholder={
              choices.length > 0 ? "Or write another answer" : "Your answer"
            }
            aria-label="Your answer"
            rows={1}
            className="min-h-9 resize-none"
          />
          <div className="flex items-center gap-2">
            <span className="mr-auto min-w-0 text-xs text-muted-foreground">
              The run waits until you answer.
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="shrink-0"
              disabled={busy}
              // Skip sends no note, and the composer keeps its text.
              onClick={() => controls.answer(id, "deny", null)}
            >
              Skip
            </Button>
            <Button
              type="submit"
              size="sm"
              className="shrink-0"
              disabled={busy || typed === ""}
            >
              Send
            </Button>
          </div>
          <AnswerError approvalId={id} />
        </form>
      ) : (
        <div
          data-slot="approval-answer"
          className="flex gap-2 border-t bg-subtle px-3.5 py-2.5 text-xs leading-5 text-muted-foreground"
        >
          <MessageCircleReplyIcon
            aria-hidden
            className="mt-0.5 size-3.5 shrink-0"
          />
          {state !== "denied" && state !== "cancelled" && approval.note ? (
            <p className="min-w-0 wrap-break-word whitespace-pre-wrap">
              <span className="font-medium text-foreground">You answered:</span>{" "}
              {approval.note}
            </p>
          ) : (
            <p className="font-medium text-foreground">
              {state === "denied"
                ? "You skipped this question."
                : state === "cancelled"
                  ? "The run ended before an answer."
                  : "You closed the question with no answer."}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/** The card for a question of the agent to the owner. */
export const OWNER_QUESTION_CARD: HostApprovalCard = {
  shows: isOwnerQuestion,
  answeredLabel: (approval) =>
    approval.state === "approved"
      ? "answered by you"
      : approval.state === "denied"
        ? "skipped by you"
        : null,
  Card({ approval, anchorRef }) {
    return <OwnerQuestionCard approval={approval} anchorRef={anchorRef} />
  },
}
