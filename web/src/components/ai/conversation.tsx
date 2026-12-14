import { ArrowDownIcon } from "lucide-react"
import * as React from "react"

import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { cn } from "@/lib/utils"

/**
 * The scroll view of a chat. It follows the newest message while the view
 * is at the end, and stops when the owner scrolls up. It needs a
 * MessageScrollerProvider above it.
 */
export function Conversation({
  className,
  children,
  ...props
}: React.ComponentProps<typeof MessageScroller>) {
  return (
    <MessageScroller
      className={cn("relative min-h-0 flex-1", className)}
      {...props}
    >
      {children}
      <ConversationScrollButton />
    </MessageScroller>
  )
}

export function ConversationContent({
  className,
  children,
  label = "Conversation",
  ref,
  viewportRef,
}: {
  className?: string
  children: React.ReactNode
  label?: string
  /** The element that holds the messages, as tall as all of them. */
  ref?: React.Ref<HTMLDivElement>
  /** The element that scrolls. */
  viewportRef?: React.Ref<HTMLDivElement>
}) {
  return (
    <MessageScrollerViewport
      ref={viewportRef}
      aria-label={label}
      className="px-4 [--scroll-fade-b-size:min(4rem,15%)] md:px-5"
    >
      <MessageScrollerContent
        ref={ref}
        className={cn(
          "mx-auto w-full max-w-3xl gap-5 pt-4 pb-8 md:pt-6",
          className,
        )}
      >
        {children}
        {/* A panel over the end of the transcript sets its height, so the
            end stays in view: the queue of the composer sets
            --conversation-overlay, and the pinned bar of a run
            --conversation-bar. The margin takes back the gap, so the spacer
            has no size unset. */}
        <div
          aria-hidden
          className="-mt-5 h-[calc(var(--conversation-overlay,0px)+var(--conversation-bar,0px))] shrink-0"
        />
      </MessageScrollerContent>
    </MessageScrollerViewport>
  )
}

/** One message of the conversation, so the scroller can find it. */
export function ConversationItem({
  id,
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerItem> & { id: string }) {
  return (
    <MessageScrollerItem
      messageId={id}
      className={cn("[content-visibility:visible]", className)}
      {...props}
    />
  )
}

/**
 * The "Latest" pill. It sits in the fade at the bottom of the view while the
 * view is away from the end. It hides while the pinned bar of a run shows,
 * so one control shows above the composer at a time, at every width. It sits
 * above the queue of the composer (--conversation-overlay), which lies over
 * the end of the transcript.
 */
export function ConversationScrollButton({
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerButton>) {
  return (
    <MessageScrollerButton
      variant="outline"
      size="sm"
      className={cn(
        // A pill with a solid face and a word, as it sits over the fade.
        // oxlint-disable-next-line shadcn/no-restyle -- the stock button has no pill, and this part runs on the stock ui
        "h-8 gap-1.5 rounded-full px-3 text-xs shadow-sm data-[direction=end]:bottom-[calc(0.75rem+var(--conversation-overlay,0px))] dark:bg-background dark:hover:bg-muted",
        "in-[[data-slot=run-view]:has([data-slot=pinned-bar])]:hidden",
        className,
      )}
      {...props}
    >
      <ArrowDownIcon aria-hidden />
      Latest
    </MessageScrollerButton>
  )
}
