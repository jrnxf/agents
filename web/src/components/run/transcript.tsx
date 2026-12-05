import { cn } from "@/lib/utils"
import type { ApprovalCardState, TranscriptItem } from "@/api/transcript"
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
  ResultCard,
  RetryCard,
  StepRow,
  type FailureContext,
  ThinkingLine,
  UserRow,
} from "./steps"
import { useAnchorRef } from "./pinned-bar"

type RegisterAnchor = (itemId: string, el: HTMLElement | null) => void

function ItemView({
  item,
  card,
  failure,
  registerAnchor,
  onUnfold,
}: {
  item: TranscriptItem
  /** Set when the item is a step that shows its approval card. */
  card: ApprovalCardState | null
  failure: FailureContext | null
  registerAnchor: RegisterAnchor
  onUnfold: () => void
}) {
  // The buttons of the item report here, for the pinned bar.
  const anchorRef = useAnchorRef(registerAnchor, item.id)
  switch (item.type) {
    case "marker":
      return <MarkerRow text={item.text} />
    case "user":
      return <UserRow text={item.text} note={item.note} />
    case "group":
      return <GroupRow group={item.group} onUnfold={onUnfold} />
    case "result":
      // The card sits in the content column of the step grid.
      return (
        <div className="pl-9">
          <ResultCard
            sentence={item.sentence}
            meta={item.meta}
            link={item.link}
          />
        </div>
      )
    case "failure":
      // The card sits in the content column of the step grid.
      return (
        <div className="pl-9">
          <RetryCard
            failure={{
              kind: failure?.failure.kind ?? null,
              message: item.message,
              detail: failure?.failure.detail ?? null,
              step: null,
            }}
            saidAt={failure?.saidAt}
            agentId={failure?.agentId}
            anchorRef={anchorRef}
          />
        </div>
      )
    case "step":
      return (
        <StepRow
          step={item.step}
          subagent={item.subagent}
          card={card}
          failure={item.failed ? failure : null}
          anchorRef={anchorRef}
        />
      )
  }
}

/**
 * AI Elements: Chat, on Message Scroller. The scroller follows the newest
 * step while the view is at the end, and stops when the owner scrolls up.
 */
export function Transcript({
  items,
  cards,
  failure,
  thinking,
  registerAnchor,
  onUnfold,
  className,
}: {
  items: TranscriptItem[]
  /** The steps of a waiting run that show an approval card, by step number. */
  cards: ReadonlyMap<number, ApprovalCardState>
  /** Why the run failed. Null for a run that did not fail. */
  failure: FailureContext | null
  /** The number of the next step, shown with a shimmer line. */
  thinking: number | null
  /** Receives the buttons of each item that has some, for the pinned bar. */
  registerAnchor: RegisterAnchor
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
                card={
                  item.type === "step"
                    ? (cards.get(item.step.step) ?? null)
                    : null
                }
                failure={failure}
                registerAnchor={registerAnchor}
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
