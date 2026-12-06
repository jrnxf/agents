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
}: {
  className?: string
  children: React.ReactNode
  label?: string
}) {
  return (
    <MessageScrollerViewport aria-label={label} className="px-4 md:px-5">
      <MessageScrollerContent
        className={cn(
          "mx-auto w-full max-w-3xl gap-5 pt-4 pb-8 md:pt-6",
          className,
        )}
      >
        {children}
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

export function ConversationScrollButton(
  props: React.ComponentProps<typeof MessageScrollerButton>,
) {
  return (
    <MessageScrollerButton
      variant="outline"
      className="rounded-full shadow-sm"
      {...props}
    />
  )
}
