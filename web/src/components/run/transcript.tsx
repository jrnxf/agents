import { cn } from "@/lib/utils"
import type { TranscriptItem } from "@/api/transcript"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import {
  GroupRow,
  MarkerRow,
  RetryCard,
  StepRow,
  ThinkingLine,
  UserRow,
  type AnchorRef,
} from "./steps"

function ItemView({
  item,
  waiting,
  failureMessage,
  anchorRef,
  onUnfold,
}: {
  item: TranscriptItem
  waiting: boolean
  failureMessage: string | null
  anchorRef: AnchorRef
  onUnfold: () => void
}) {
  switch (item.type) {
    case "marker":
      return <MarkerRow text={item.text} />
    case "user":
      return <UserRow text={item.text} note={item.note} />
    case "group":
      return <GroupRow group={item.group} onUnfold={onUnfold} />
    case "failure":
      // The card sits in the content column of the step grid.
      return (
        <div className="pl-9">
          <RetryCard
            stepNumber={null}
            message={item.message}
            anchorRef={anchorRef}
          />
        </div>
      )
    case "step": {
      const { step } = item
      const asks =
        waiting && step.approval !== null && step.status === "running"
      return (
        <StepRow
          step={step}
          waiting={asks}
          failure={item.failed ? { message: failureMessage } : null}
          // Only the step with the buttons reports to the pinned bar.
          anchorRef={asks || item.failed ? anchorRef : undefined}
        />
      )
    }
  }
}

/**
 * AI Elements: Chat, on Message Scroller. The scroller follows the newest
 * step while the view is at the end, and stops when the owner scrolls up.
 */
export function Transcript({
  items,
  waiting,
  failureMessage,
  thinking,
  anchorRef,
  onUnfold,
  className,
}: {
  items: TranscriptItem[]
  /** The run waits for the owner. */
  waiting: boolean
  /** Why the run failed. Null for a run that did not fail. */
  failureMessage: string | null
  /** The number of the next step, shown with a shimmer line. */
  thinking: number | null
  anchorRef: AnchorRef
  onUnfold: () => void
  className?: string
}) {
  return (
    <MessageScroller className={cn("@container/tr", className)}>
      <MessageScrollerViewport aria-label="Run transcript" className="px-5">
        <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-4 py-5">
          {items.map((item) => (
            <MessageScrollerItem
              key={item.id}
              messageId={item.id}
              className={cn(
                "[content-visibility:visible]",
                (item.type === "marker" || item.type === "user") && "py-1"
              )}
            >
              <ItemView
                item={item}
                waiting={waiting}
                failureMessage={failureMessage}
                anchorRef={anchorRef}
                onUnfold={onUnfold}
              />
            </MessageScrollerItem>
          ))}
          {thinking !== null && (
            <MessageScrollerItem
              messageId="thinking"
              className="[content-visibility:visible]"
            >
              <ThinkingLine n={thinking} />
            </MessageScrollerItem>
          )}
        </MessageScrollerContent>
      </MessageScrollerViewport>
      <MessageScrollerButton />
    </MessageScroller>
  )
}
