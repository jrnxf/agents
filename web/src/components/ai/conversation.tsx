import { ArrowDownIcon } from "lucide-react"
import * as React from "react"

import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/components/ui/message-scroller"
import { useScrollMotion } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

/**
 * Whether the view follows the end, as the scroller decides it: "end" while
 * it follows, "owner" after the owner scrolled, "jump" after a jump to a
 * message. The scroller does not export its mode, so the conversation keeps
 * this copy, from the same events.
 */
export type ConversationFollow = "end" | "owner" | "jump"

/**
 * What moves the view: a wheel, a touch or a scroll key of the owner, or a
 * scroll up while the owner holds a press on the view, as on its scrollbar,
 * overlay or not ("owner"), a jump to a message ("jump"), a scroll to the end
 * ("end"), and a scroll down that lands at the end ("at-end").
 */
export type FollowEvent = "owner" | "jump" | "end" | "at-end"

/**
 * The next mode, as the scroller sets it (with the patch of the scroller in
 * `patches/`). The owner stops the follow at once, before the view moves. A
 * scroll down that lands at the end starts it again, but not after a jump:
 * the jump holds its message until the owner scrolls or something scrolls
 * to the end. Only a scroll down counts, so the late scroll event of a
 * follow scroll does not start the follow again after the owner scrolled up.
 */
export function nextFollow(
  mode: ConversationFollow,
  event: FollowEvent,
): ConversationFollow {
  switch (event) {
    case "owner":
      return "owner"
    case "jump":
      return "jump"
    case "end":
      return "end"
    case "at-end":
      return mode === "owner" ? "end" : mode
  }
}

/**
 * How far from the end the view still counts as at the end, as the scroller
 * counts it (its `scrollEdgeThreshold` default).
 */
export const END_SLACK_PX = 8

// The keys that scroll the view, as the scroller counts them.
const SCROLL_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
  " ",
])

// The scroll keys that move the view down. Space moves it up with Shift.
const DOWN_KEYS = new Set(["ArrowDown", "End", "PageDown"])

/** The scroll box of a view, as `inputMoves` reads it. */
type ScrollBox = Pick<
  HTMLElement,
  "scrollTop" | "scrollHeight" | "clientHeight"
>

/**
 * Whether an input of the owner can move the view, as the patch of the
 * scroller decides it: down while the view is away from the end, and up or
 * of no known direction (`undefined`) whenever the view can scroll. A view
 * that cannot scroll moves for neither. An input up at the start still
 * counts: the view may sit there only until its jump to the end.
 * Only an input that moves the view stops the follow, as `use-stick-to-bottom`
 * escapes its lock only on a wheel up in a view that can scroll. So a key or
 * a wheel down at the end, or a wheel on a short thread, keeps the follow.
 */
export function inputMoves(
  view: ScrollBox,
  down: boolean | undefined,
): boolean {
  const max = view.scrollHeight - view.clientHeight
  if (max <= 0.5) return false
  return down !== true || max - view.scrollTop > END_SLACK_PX
}

/**
 * Whether a box between the input's target and the view scrolls by itself
 * in the input's direction, so it takes the input and the view stays still.
 * A box at its edge lets the scroll chain to the view, so it does not count.
 * An input of no known direction counts any box that can scroll. The patch
 * of the scroller has the same rule (`__inner`).
 */
function innerScrolls(
  target: EventTarget | null,
  view: HTMLElement,
  down?: boolean,
): boolean {
  for (
    let each = target instanceof Element ? target : null;
    each !== null && each !== view;
    each = each.parentElement
  ) {
    const overflow = getComputedStyle(each).overflowY
    const max = each.scrollHeight - each.clientHeight
    if (overflow !== "auto" && overflow !== "scroll") continue
    if (max <= 0.5) continue
    if (down === undefined) return true
    if (down ? max - each.scrollTop > 0.5 : each.scrollTop > 0.5) return true
  }
  return false
}

const FollowContext =
  React.createContext<React.RefObject<ConversationFollow> | null>(null)

/**
 * The scroller of a conversation, with the follow mode that
 * `useConversationFollow` reads. Use it with `useConversationScroller`, so a
 * jump to a message counts.
 */
export function ConversationProvider({
  children,
  ...props
}: React.ComponentProps<typeof MessageScrollerProvider>) {
  const follow = React.useRef<ConversationFollow>(
    props.autoScroll === true ? "end" : "owner",
  )
  return (
    <MessageScrollerProvider {...props}>
      <FollowContext value={follow}>{children}</FollowContext>
    </MessageScrollerProvider>
  )
}

/** The scroll moves of the scroller, which also set the follow mode. */
export function useConversationScroller(): ReturnType<
  typeof useMessageScroller
> {
  const scroller = useMessageScroller()
  const followRef = React.use(FollowContext)
  return React.useMemo(() => {
    const note = (event: FollowEvent) => {
      if (followRef !== null) {
        followRef.current = nextFollow(followRef.current, event)
      }
    }
    return {
      scrollToEnd: (options) => {
        note("end")
        return scroller.scrollToEnd(options)
      },
      scrollToStart: (options) => {
        note("owner")
        return scroller.scrollToStart(options)
      },
      scrollToMessage: (id, options) => {
        const moved = scroller.scrollToMessage(id, options)
        if (moved) note("jump")
        return moved
      },
    }
  }, [scroller, followRef])
}

/**
 * The follow mode of the view, or null with no `ConversationProvider`. It
 * is a ref, so a resize handler reads the mode of its own frame.
 */
export function useConversationFollow(): React.RefObject<ConversationFollow> | null {
  return React.use(FollowContext)
}

/**
 * Keeps a view that is at the end at the end in the frame that the messages
 * grow. The scroller follows a message that grows only in the frame after
 * (its resize handler waits for an animation frame), so the new text drew
 * one frame under the fold and then the view moved: on the run page, the end
 * of a run moved the view in three steps, and in the thread view, a
 * streamed reply fell up to 34px under the fold for a frame at each growth.
 * The run page and the thread view both call it. A message that comes as a
 * new child already scrolls in its frame. The scroller then finds the view
 * at the end and moves nothing. It moves the view only while the scroller
 * follows the end (`useConversationFollow`). A view that the owner scrolled
 * with a wheel, a touch or a key, that jumped to a message, or that the
 * scroller anchors to a message (its spacer has a height) stays where it is.
 */
export function useEndInFrame(
  content: React.RefObject<HTMLDivElement | null>,
  viewport: React.RefObject<HTMLDivElement | null>,
): void {
  const followRef = React.use(FollowContext)
  React.useLayoutEffect(() => {
    const node = content.current
    const view = viewport.current
    if (node === null || view === null) return
    let height = view.scrollHeight
    const atEnd = () =>
      height - view.scrollTop - view.clientHeight <= END_SLACK_PX
    let end = atEnd()
    const onScroll = () => {
      height = view.scrollHeight
      end = atEnd()
    }
    // Runs after layout and before paint.
    const observer = new ResizeObserver(() => {
      const was = end
      height = view.scrollHeight
      const spacer = node.querySelector<HTMLElement>(
        ":scope > [data-message-scroller-spacer]",
      )
      const follows = followRef === null || followRef.current === "end"
      if (was && follows && (spacer === null || spacer.hidden)) {
        view.scrollTop = height - view.clientHeight
      }
      end = atEnd()
    })
    observer.observe(node)
    view.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      observer.disconnect()
      view.removeEventListener("scroll", onScroll)
    }
  }, [content, viewport, followRef])
}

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
  before,
}: {
  className?: string
  children: React.ReactNode
  label?: string
  /**
   * What scrolls above the messages and is not one of them, such as the
   * skeleton of the earlier turns of a thread. The first message stays the
   * first child of the messages, so the scroller keeps the place when
   * messages land above it.
   */
  before?: React.ReactNode
  /** The element that holds the messages, as tall as all of them. */
  ref?: React.Ref<HTMLDivElement>
  /** The element that scrolls. */
  viewportRef?: React.Ref<HTMLDivElement>
}) {
  const followRef = React.use(FollowContext)
  const note = (event: FollowEvent) => {
    if (followRef !== null) {
      followRef.current = nextFollow(followRef.current, event)
    }
  }
  // With something above the messages, the two sit together at the end of
  // the view, as the messages alone do: the free space of a short thread
  // goes above that part, not between it and the messages. An auto margin,
  // not justify-end, so the start of a tall thread stays in reach.
  const above = before !== undefined && before !== null && before !== false
  // The scroll position of the last scroll event, or of the moment of an
  // input of the owner that does not move down, so a scroll event can tell a
  // move up or down.
  const lastTop = React.useRef(0)
  // A main-button press on the view itself, such as on its scrollbar, until
  // its release. Its signal removes the window listeners of the release.
  const held = React.useRef<AbortController | null>(null)
  React.useEffect(() => () => held.current?.abort(), [])
  // The finger of a touch on the view, so a move has a direction.
  const touchY = React.useRef<number | null>(null)
  // A wheel can move the view before its event comes, and the scroll event
  // comes after it. So an input that moves down keeps the last position, and
  // its scroll event still reads as a move down, which can land at the end.
  // An input that cannot move the view changes nothing (`inputMoves`).
  const owner = (
    view: HTMLElement,
    target: EventTarget | null,
    down?: boolean,
  ) => {
    if (!inputMoves(view, down) || innerScrolls(target, view, down)) return
    if (down !== true) lastTop.current = view.scrollTop
    note("owner")
  }
  return (
    <MessageScrollerViewport
      ref={viewportRef}
      aria-label={label}
      onWheel={(event) => {
        // A wheel with no vertical part does not scroll the view, and a
        // ctrl+wheel (a pinch on a trackpad) zooms the page.
        if (event.deltaY === 0 || event.ctrlKey) return
        owner(event.currentTarget, event.target, event.deltaY > 0)
      }}
      onTouchStart={(event) => {
        touchY.current = event.touches[0]?.clientY ?? null
      }}
      onTouchMove={(event) => {
        const y = event.touches[0]?.clientY
        const last = touchY.current
        touchY.current = y ?? null
        // A finger that moves up scrolls the view down.
        const view = event.currentTarget
        if (y === undefined || last === null) owner(view, event.target)
        else if (y !== last) owner(view, event.target, y < last)
      }}
      onTouchEnd={() => {
        touchY.current = null
      }}
      onTouchCancel={() => {
        touchY.current = null
      }}
      onKeyDown={(event) => {
        if (!SCROLL_KEYS.has(event.key)) return
        const down =
          DOWN_KEYS.has(event.key) || (event.key === " " && !event.shiftKey)
        owner(event.currentTarget, event.target, down)
      }}
      onPointerDown={(event) => {
        // An overlay scrollbar takes no width, so a press on the view itself
        // holds, and a scroll up while it holds is the owner's.
        const view = event.currentTarget
        if (event.button !== 0 || event.target !== view) return
        held.current?.abort()
        const release = new AbortController()
        const end = () => {
          release.abort()
          if (held.current === release) held.current = null
        }
        const on = { capture: true, signal: release.signal }
        window.addEventListener("pointerup", end, on)
        window.addEventListener("pointercancel", end, on)
        // A press can lose its pointerup, out of the window or under a
        // context menu. So a move with no button held ends it. No such move
        // comes during a scrollbar drag.
        window.addEventListener(
          "pointermove",
          (move) => {
            if (move.buttons === 0) end()
          },
          on,
        )
        // A ctrl+press gives a menu of the main button at once, and its drag
        // can go on. So the press stops holding, and a scroll up counts only
        // after a move of the pointer since the last scroll event, and when
        // the view is not at its end after it. A right press or the menu key
        // during a drag gives a menu of another button.
        window.addEventListener(
          "contextmenu",
          (menu) => {
            if (menu.button !== 0 || held.current !== release) return
            held.current = null
            let top = view.scrollTop
            // A move with no button held ends the press, so a move here is
            // a drag. A scroll that the layout makes comes with no move.
            let moved = false
            window.addEventListener(
              "pointermove",
              () => {
                moved = true
              },
              on,
            )
            const scroll = () => {
              const end = view.scrollHeight - view.clientHeight - view.scrollTop
              // The view moved up already, so this skips `inputMoves`.
              if (moved && view.scrollTop < top - 0.5 && end > 0.5) {
                lastTop.current = view.scrollTop
                note("owner")
              }
              moved = false
              top = view.scrollTop
            }
            view.addEventListener("scroll", scroll, { signal: release.signal })
          },
          on,
        )
        held.current = release
        lastTop.current = view.scrollTop
      }}
      onScroll={(event) => {
        const view = event.currentTarget
        const up = view.scrollTop < lastTop.current - 0.5
        const down = view.scrollTop > lastTop.current + 0.5
        lastTop.current = view.scrollTop
        if (held.current !== null && up) note("owner")
        const gap = view.scrollHeight - view.scrollTop - view.clientHeight
        if (gap <= END_SLACK_PX && down) note("at-end")
      }}
      className={cn(
        "px-4 [--scroll-fade-b-size:min(4rem,15%)] md:px-5",
        above && "flex flex-col [&>:first-child]:mt-auto",
      )}
    >
      {before}
      <MessageScrollerContent
        ref={ref}
        className={cn(
          "mx-auto w-full max-w-3xl gap-5 pt-4 pb-8 md:pt-6",
          above && "min-h-0 shrink-0",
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
 * so one control shows above the composer at a time, at every width. It
 * also hides while it lies over the buttons of a step (usePillClear of the
 * run view). It hides with its box kept, so the run view can measure it. It
 * sits above the queue of the composer (--conversation-overlay), which lies
 * over the end of the transcript. Under reduced motion it jumps to the end
 * at once, as the scroller scrolls smooth by default.
 */
export function ConversationScrollButton({
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerButton>) {
  const behavior = useScrollMotion()
  return (
    <MessageScrollerButton
      behavior={behavior}
      variant="outline"
      size="sm"
      className={cn(
        // A pill with a solid face and a word, as it sits over the fade.
        // oxlint-disable-next-line shadcn/no-restyle -- the stock button has no pill, and this part runs on the stock ui
        "h-8 gap-1.5 rounded-full px-3 text-xs shadow-sm data-[direction=end]:bottom-[calc(0.75rem+var(--conversation-overlay,0px))] dark:bg-background dark:hover:bg-muted",
        "in-[[data-slot=run-view]:has([data-slot=pinned-bar])]:invisible in-[[data-slot=run-view][data-pill-over-buttons]]:invisible",
        className,
      )}
      {...props}
    >
      <ArrowDownIcon aria-hidden />
      Latest
    </MessageScrollerButton>
  )
}
