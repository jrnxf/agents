import { Link } from "@tanstack/react-router"

import { cn } from "@/lib/utils"
import type { ApprovalCardState, TranscriptItem } from "@/api/transcript"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { Marker, MarkerContent } from "@/components/ui/marker"
import {
  MarkerRow,
  RetryCard,
  type FailureContext,
  ThinkingLine,
  UserRow,
} from "./steps"
import { TurnRow } from "./turn-row"
import { useAnchorRef } from "./pinned-bar"

type RegisterAnchor = (itemId: string, el: HTMLElement | null) => void

function ItemView({
  item,
  cards,
  failure,
  registerAnchor,
}: {
  item: TranscriptItem
  cards: ReadonlyMap<number, ApprovalCardState>
  failure: FailureContext | null
  registerAnchor: RegisterAnchor
}) {
  // The buttons of the item report here, for the pinned bar.
  const anchorRef = useAnchorRef(registerAnchor, item.id)
  switch (item.type) {
    case "marker":
      return item.link === undefined ? (
        <MarkerRow text={item.text} />
      ) : (
        <Marker variant="separator" className="text-xs">
          <MarkerContent>
            <Link
              to="/runs/$runId"
              params={{ runId: item.link.runId }}
              className="rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {item.text}
            </Link>
          </MarkerContent>
        </Marker>
      )
    case "user":
      return <UserRow text={item.text} note={item.note} />
    case "failure":
      return (
        <div className="border-t pt-2.5 md:pl-8">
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
    case "turn":
      return (
        <TurnRow
          turn={item.turn}
          cards={cards}
          failedStep={item.failedStep}
          failure={item.failedStep === null ? null : failure}
          registerAnchor={registerAnchor}
        />
      )
  }
}

/**
 * AI Elements: Chat, on Message Scroller. The scroller follows the newest
 * turn while the view is at the end, and stops when the owner scrolls up.
 */
export function Transcript({
  items,
  cards,
  failure,
  thinking,
  registerAnchor,
  head,
  className,
}: {
  items: TranscriptItem[]
  /** The calls of a waiting run that show an approval card, by step number. */
  cards: ReadonlyMap<number, ApprovalCardState>
  /** Why the run failed. Null for a run that did not fail. */
  failure: FailureContext | null
  /** The number of the next turn, shown with a spinner line. */
  thinking: number | null
  /** Receives the buttons of each item that has some, for the pinned bar. */
  registerAnchor: RegisterAnchor
  /** What shows above the turns and scrolls with them, as the phone hero. */
  head?: React.ReactNode
  className?: string
}) {
  return (
    <MessageScroller className={cn("@container/tr", className)}>
      <MessageScrollerViewport
        aria-label="Run transcript"
        className="px-4 md:px-5"
      >
        <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-0 py-4 md:py-5">
          {head}
          {items.map((item) => (
            <MessageScrollerItem
              key={item.id}
              messageId={item.id}
              className={cn(
                "[content-visibility:visible]",
                (item.type === "marker" || item.type === "user") && "py-2"
              )}
            >
              <ItemView
                item={item}
                cards={cards}
                failure={failure}
                registerAnchor={registerAnchor}
              />
            </MessageScrollerItem>
          ))}
          {thinking !== null && (
            <MessageScrollerItem
              messageId="thinking"
              className="border-t py-2.5 [content-visibility:visible]"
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
