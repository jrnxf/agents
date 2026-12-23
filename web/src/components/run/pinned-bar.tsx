import {
  ArrowDownIcon,
  CircleXIcon,
  RotateCcwIcon,
  ShieldQuestionIcon,
} from "lucide-react"
import * as React from "react"

import { useRunControls } from "./controls"
import { useConversationScroller } from "@/components/ai/conversation"
import { Button } from "@/components/ui/button"
import { useMessageScrollerScrollable } from "@/components/ui/message-scroller"
import { cn } from "@/lib/utils"

import type { RegisterAnchor } from "@/components/chat/anchors"

/**
 * What the pinned bar stands for: the open approval of a waiting run, or the
 * retry of a failed run. `itemId` is the transcript item with the buttons.
 */
export type PinnedTarget = {
  itemId: string
  /** The key of the buttons that the bar stands in for, in the anchors. */
  anchorId: string
  stepNumber: number | null
  title: string
  detail: string
} & (
  | { kind: "approval"; approvalId: string | null }
  | { kind: "failed"; from: "step" | "start" }
)

type Anchors = ReadonlyMap<string, HTMLElement>

/**
 * The buttons that the pinned bar can stand in for, by transcript item: the
 * buttons of each approval card with no answer, or the retry buttons.
 */
export function useAnchors(): {
  anchors: Anchors
  register: RegisterAnchor
} {
  const [anchors, setAnchors] = React.useState<Anchors>(new Map())
  const register = React.useCallback(
    (itemId: string, el: HTMLElement | null) =>
      setAnchors((current) => {
        if ((current.get(itemId) ?? null) === el) return current
        const next = new Map(current)
        if (el === null) next.delete(itemId)
        else next.set(itemId, el)
        return next
      }),
    [],
  )
  return { anchors, register }
}

// The share of the buttons that must show for them to count as in view.
const IN_VIEW_RATIO = 0.6

/**
 * The height of the queue of the composer over the end of the transcript,
 * or 0 with no queue. The queue sets it as --conversation-overlay on a box
 * above the transcript, so an element in the transcript inherits it.
 */
export function overlayHeight(element: Element): number {
  const value = getComputedStyle(element).getPropertyValue(
    "--conversation-overlay",
  )
  return Number.parseFloat(value) || 0
}

/**
 * Watches the buttons at the steps. True when all of them left the frame of
 * the transcript, so the pinned bar must stand in. With several approval
 * cards, buttons of one card in view are enough: the owner has an answer at
 * hand. Buttons under the queue of the composer count as out of view.
 */
export function useLeftView(anchors: Anchors): boolean {
  const [inView, setInView] = React.useState<ReadonlyMap<Element, boolean>>(
    new Map(),
  )
  React.useEffect(() => {
    const [first] = anchors.values()
    if (first === undefined) return
    const root = first.closest<HTMLElement>(
      "[data-slot=message-scroller-viewport]",
    )
    // The observer reports at each threshold, many times for one change of
    // in view, so the state keeps its map when no answer changed.
    const report = (entries: IntersectionObserverEntry[]) =>
      setInView((current) => {
        // The buttons of an answered card are gone from the page.
        const next = new Map(
          [...current].filter(([element]) => element.isConnected),
        )
        for (const entry of entries) {
          next.set(
            entry.target,
            entry.isIntersecting && entry.intersectionRatio >= IN_VIEW_RATIO,
          )
        }
        const same =
          next.size === current.size &&
          [...next].every(([element, seen]) => current.get(element) === seen)
        return same ? current : next
      })
    // The queue lies over the end of the transcript, so the frame stops at
    // its top. The queue grows and shrinks, and an observer keeps the margin
    // it got, so a new height makes a new observer.
    let observer: IntersectionObserver | null = null
    let overlay = -1
    const observe = () => {
      const height = overlayHeight(root ?? first)
      if (height === overlay) return
      overlay = height
      observer?.disconnect()
      observer = new IntersectionObserver(report, {
        root,
        rootMargin: `0px 0px ${-height}px 0px`,
        threshold: [0, IN_VIEW_RATIO, 1],
      })
      for (const element of anchors.values()) observer.observe(element)
    }
    observe()
    // The queue sets its height on the style of a box above the transcript.
    const styles = new MutationObserver(observe)
    for (let box = first.parentElement; box !== null; box = box.parentElement) {
      styles.observe(box, { attributes: true, attributeFilter: ["style"] })
    }
    return () => {
      styles.disconnect()
      observer?.disconnect()
    }
  }, [anchors])
  // Buttons with no report yet count as in view, so the bar never flashes.
  return (
    anchors.size > 0 &&
    [...anchors.values()].every((element) => inView.get(element) === false)
  )
}

/**
 * True when the buttons leave the frame at the end of the transcript, so the
 * pinned bar shows there. The room of the bar (useBarRoom) follows this, not
 * the bar: a room that came with the bar made the transcript taller as the
 * view reached the end, and the scroller followed the new end in a second
 * step. The jump of the "Latest" pill moved 48px one frame later under
 * reduced motion, and its smooth scroll ended in a snap. The answer does not
 * depend on the scroll, so a scroll never changes the height of the
 * transcript. It is read again when the transcript or its view changes size.
 */
export function useLeftAtEnd(anchors: Anchors): boolean {
  const [left, setLeft] = React.useState(false)
  React.useLayoutEffect(() => {
    const [first] = anchors.values()
    if (first === undefined) return
    const viewport = first.closest<HTMLElement>(
      "[data-slot=message-scroller-viewport]",
    )
    if (viewport === null) return
    const check = () =>
      setLeft(
        leavesFrame(
          anchors,
          viewport,
          viewport.scrollHeight - viewport.clientHeight,
        ),
      )
    check()
    // The queue and the room of the bar set the height of the spacer at the
    // end of the transcript, so they change its size too.
    const sizes = new ResizeObserver(check)
    sizes.observe(viewport)
    for (const box of viewport.children) sizes.observe(box)
    return () => sizes.disconnect()
  }, [anchors])
  return anchors.size > 0 && left
}

/**
 * True when no buttons would be in view at the scroll position `top`, as
 * useLeftView counts them.
 */
function leavesFrame(
  anchors: Anchors,
  viewport: HTMLElement,
  top: number,
): boolean {
  const view = viewport.getBoundingClientRect()
  const frameTop = view.top + viewport.clientTop
  const frameBottom = frameTop + viewport.clientHeight - overlayHeight(viewport)
  const by = top - viewport.scrollTop
  return [...anchors.values()].every((anchor) => {
    const box = anchor.getBoundingClientRect()
    // Buttons in a closed panel have no box, and the observer does not see
    // them either.
    if (box.height === 0) return true
    const shown =
      Math.min(box.bottom - by, frameBottom) - Math.max(box.top - by, frameTop)
    return shown / box.height < IN_VIEW_RATIO
  })
}

/**
 * Hides the pinned bar on the scroll of the transcript, in the frame of the
 * scroll, while buttons are in view. Give it to the box of the bar.
 *
 * useLeftView hides the bar too, but an observer reports after the frame
 * paints, and its state commits later still. The compositor also moves the
 * scroll a frame before the main thread runs. So a fling to the end painted
 * the bar over the retry for two frames (33ms), and a hide in the scroll
 * event would still paint it for one. An animation on a scroll timeline runs
 * on the compositor with the scroll. It must be in effect at every offset:
 * one that starts to take effect in the middle of the scroll reached the
 * compositor a frame late in Chromium. So one animation covers the whole
 * scroll, at opacity 1, with a step to 0 over each range of offsets in which
 * buttons are in view, as useLeftView counts them. With no scroll timelines
 * in the browser, useLeftView alone hides the bar.
 */
export function useBarFade(
  anchors: Anchors,
): React.RefCallback<HTMLDivElement> {
  return React.useCallback(
    (box: HTMLDivElement | null) => {
      if (box === null || typeof ScrollTimeline === "undefined") return
      const [first] = anchors.values()
      if (first === undefined) return
      const viewport = first.closest<HTMLElement>(
        "[data-slot=message-scroller-viewport]",
      )
      if (viewport === null) return
      const fade = box.animate(null, {
        timeline: new ScrollTimeline({ source: viewport, axis: "block" }),
        fill: "both",
      })
      const effect = fade.effect
      if (!(effect instanceof KeyframeEffect)) return () => fade.cancel()
      const check = () => effect.setKeyframes(fadeFrames(anchors, viewport))
      check()
      // As in useLeftAtEnd: the queue and the room of the bar set the height
      // of the spacer at the end of the transcript. New keyframes on each
      // size change, and a new animation on a new anchors map, may reach the
      // compositor a frame late. That is accepted: a failed run does not
      // stream, and anchors change seldom.
      const sizes = new ResizeObserver(check)
      sizes.observe(viewport)
      for (const child of viewport.children) sizes.observe(child)
      return () => {
        sizes.disconnect()
        fade.cancel()
      }
    },
    [anchors],
  )
}

/**
 * The opacity of the bar over the scroll of the transcript, as keyframes
 * from its top (offset 0) to its end (offset 1): 0 where an anchor is in
 * view, else 1. An anchor shows IN_VIEW_RATIO of itself from the offset at
 * which that much of it rose over the bottom of the frame, to the offset at
 * which only that much of it is under the top. An anchor with no box, or
 * taller than the frame, is skipped here: the fade stays at 1, while
 * useLeftView may still hide the bar. That error is safe.
 */
function fadeFrames(anchors: Anchors, viewport: HTMLElement): Keyframe[] {
  const end = viewport.scrollHeight - viewport.clientHeight
  if (end <= 0) return []
  const view = viewport.getBoundingClientRect()
  const frameTop = view.top + viewport.clientTop
  const frameHeight = viewport.clientHeight - overlayHeight(viewport)
  const ranges: [number, number][] = []
  for (const anchor of anchors.values()) {
    const box = anchor.getBoundingClientRect()
    if (box.height === 0 || box.height > frameHeight) continue
    // The top of the anchor in the transcript, at offset 0.
    const top = box.top - frameTop + viewport.scrollTop
    const from = Math.max(0, top + IN_VIEW_RATIO * box.height - frameHeight)
    const to = Math.min(end, top + (1 - IN_VIEW_RATIO) * box.height)
    if (from <= to) ranges.push([from / end, to / end])
  }
  ranges.sort(([a], [b]) => a - b)
  const merged: [number, number][] = []
  for (const [from, to] of ranges) {
    const last = merged.at(-1)
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to)
    else merged.push([from, to])
  }
  // Two keyframes at one offset make a step. At offset 1 the last keyframe
  // holds, so a range that reaches the end ends the list.
  const frames: Keyframe[] = [{ offset: 0, opacity: 1 }]
  for (const [from, to] of merged) {
    frames.push({ offset: from, opacity: 1 }, { offset: from, opacity: 0 })
    frames.push({ offset: to, opacity: 0 })
    if (to < 1) frames.push({ offset: to, opacity: 1 })
  }
  if (frames.at(-1)?.opacity === 1) frames.push({ offset: 1, opacity: 1 })
  return frames
}

/**
 * Hides the "Latest" pill of the transcript while it lies over the buttons
 * at the steps, so they stay in reach. The pill keeps its place above the
 * composer, as the scroll button of T3 Code does, and the buttons win the
 * spot: it sets data-pill-over-buttons on the run view, and the pill hides
 * on it (ConversationScrollButton). A queue of notes or a short view can
 * put the buttons in the strip of the pill. The check runs in a layout
 * effect and in the scroll and observer callbacks, so the pill hides before
 * the frame of each scroll event paints. A scroll that a script sets in an
 * animation frame can still show the pill over the buttons for one frame,
 * until its scroll event.
 */
export function usePillClear(anchors: Anchors): void {
  React.useLayoutEffect(() => {
    const [first] = anchors.values()
    if (first === undefined) return
    const host = first.closest<HTMLElement>("[data-slot=run-view]")
    const viewport = first.closest<HTMLElement>(
      "[data-slot=message-scroller-viewport]",
    )
    const pill = viewport === null ? null : latestPill(viewport)
    if (host === null || viewport === null || pill === null) return
    const check = () => {
      const box = restingBox(pill)
      const over =
        box !== null &&
        [...anchors.values()].some((anchor) =>
          controlsOf(anchor).some((control) =>
            overlaps(box, control.getBoundingClientRect()),
          ),
        )
      host.toggleAttribute("data-pill-over-buttons", over)
    }
    check()
    viewport.addEventListener("scroll", check, { passive: true })
    // A new size of the view, of the buttons or of the pill moves one of
    // them.
    const sizes = new ResizeObserver(check)
    sizes.observe(viewport)
    sizes.observe(pill)
    for (const anchor of anchors.values()) sizes.observe(anchor)
    // The pill sits above the queue, which sets its height on the style of a
    // box above the transcript.
    const styles = new MutationObserver(check)
    for (let box = pill.parentElement; box !== null; box = box.parentElement) {
      styles.observe(box, { attributes: true, attributeFilter: ["style"] })
    }
    return () => {
      viewport.removeEventListener("scroll", check)
      sizes.disconnect()
      styles.disconnect()
      host.removeAttribute("data-pill-over-buttons")
    }
  }, [anchors])
}

/**
 * How far the jump to the buttons of an anchor lifts them above where it
 * puts them (`bottom`, the end of the buttons in the page), so they land
 * above the "Latest" pill with the gap that the pill keeps to the queue.
 * Zero when the pill is not over their columns, as on a wide view.
 */
export function pillLift(
  viewport: HTMLElement,
  anchor: HTMLElement,
  bottom: number,
): number {
  const pill = latestPill(viewport)
  const box = pill === null ? null : restingBox(pill)
  if (pill === null || box === null) return 0
  const across = controlsOf(anchor).some((control) => {
    const { left, right } = control.getBoundingClientRect()
    return left < box.right && box.left < right
  })
  if (!across) return 0
  const view = viewport.getBoundingClientRect()
  const queueTop =
    view.top + viewport.clientTop + viewport.clientHeight - overlayHeight(pill)
  const gap = Math.max(0, queueTop - box.bottom)
  return Math.max(0, bottom - (box.top - gap))
}

/** The "Latest" pill of the transcript, next to its view. */
function latestPill(viewport: HTMLElement): HTMLElement | null {
  return (
    viewport.parentElement?.querySelector<HTMLElement>(
      "[data-slot=message-scroller-button][data-direction=end]",
    ) ?? null
  )
}

/**
 * The box of the pill where it rests, or null while it is not in the page.
 * It slides and scales in with translate and scale, so its layout box tells
 * its place, and the horizontal center comes from its painted box. It counts
 * while it is out too: the pill is hidden before it slides in over buttons.
 */
function restingBox(pill: HTMLElement): DOMRect | null {
  const parent = pill.offsetParent
  if (parent === null) return null
  const painted = pill.getBoundingClientRect()
  const center = (painted.left + painted.right) / 2
  const top =
    parent.getBoundingClientRect().top + parent.clientTop + pill.offsetTop
  return new DOMRect(
    center - pill.offsetWidth / 2,
    top,
    pill.offsetWidth,
    pill.offsetHeight,
  )
}

/** The controls in an anchor, or the anchor itself with none. */
function controlsOf(anchor: HTMLElement): Element[] {
  const controls = [...anchor.querySelectorAll("button, a[href]")]
  return controls.length > 0 ? controls : [anchor]
}

function overlaps(a: DOMRect, b: DOMRect): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  )
}

/**
 * Brings a new target of the pinned bar into view before the frame paints,
 * when the transcript follows its end. The scroller follows a taller
 * transcript only one frame later, as it waits for an animation frame after
 * its resize observer. In that frame the retry or the approval card painted
 * below the fold, the pinned bar showed over the composer, and the next frame
 * jumped to the end. `key` names the target, null for none.
 */
export function useFollowToTarget(key: string | null): void {
  const { scrollToEnd } = useConversationScroller()
  // The scroller says "end: false" while it follows the end, so this reads
  // as "the owner did not scroll up". The value of the frame before the new
  // target counts, so the effect reads it before the next one stores it.
  const { end } = useMessageScrollerScrollable()
  const following = React.useRef(!end)
  React.useLayoutEffect(() => {
    if (key !== null && following.current) scrollToEnd({ behavior: "auto" })
  }, [key, scrollToEnd])
  React.useLayoutEffect(() => {
    following.current = !end
  }, [end])
}

/**
 * Gives the transcript room at its end for the pinned bar that lies over it,
 * so the last message stays in reach. It sets --conversation-bar
 * (ConversationContent) on the run view while the box of the bar is in the
 * page and `atEnd` (useLeftAtEnd) is true: the bar shows at the end, or waits
 * hidden for it. A bar that shows only away from the end lies over the
 * transcript with no room, as it is gone when the view reaches the end. A
 * room that came with that bar made the transcript taller while the view was
 * away from the end, and a fling that reached the end in one frame stepped
 * back by the height of the bar when the bar went.
 */
export function useBarRoom(atEnd: boolean): React.RefCallback<HTMLDivElement> {
  return React.useCallback(
    (box: HTMLDivElement | null) => {
      if (box === null || !atEnd) return
      const host = box.closest<HTMLElement>("[data-slot=run-view]")
      if (host === null) return
      const set = () =>
        host.style.setProperty("--conversation-bar", `${box.offsetHeight}px`)
      set()
      const observer = new ResizeObserver(set)
      observer.observe(box)
      return () => {
        observer.disconnect()
        host.style.removeProperty("--conversation-bar")
      }
    },
    [atEnd],
  )
}

/**
 * Custom: the compact bar that takes over when the buttons of a waiting
 * approval or a failed step leave the frame. For an approval it is one chip
 * that brings the card back, as the answer belongs at the card. For a failed
 * run it keeps the retry, as the step has no card to read first.
 */
export function PinnedBar({
  target,
  onJump,
  hidden = false,
}: {
  target: PinnedTarget
  onJump: () => void
  /** The bar holds its room hidden, so it is not the pinned bar yet. */
  hidden?: boolean
}) {
  // A hidden bar has no data-slot, so the Latest pill and the tests do not
  // count it as the pinned bar. data-pinned-hidden names it, so a frame
  // check can see a hidden bar that paints.
  const marks: BarMarks = hidden
    ? { "data-pinned-hidden": "" }
    : { "data-slot": "pinned-bar" }
  if (target.kind === "approval") {
    return <ApprovalChip target={target} onJump={onJump} marks={marks} />
  }
  return <FailedBar target={target} onJump={onJump} marks={marks} />
}

type BarMarks = { "data-slot": "pinned-bar" } | { "data-pinned-hidden": "" }

function ApprovalChip({
  target,
  onJump,
  marks,
}: {
  target: PinnedTarget & { kind: "approval" }
  onJump: () => void
  marks: BarMarks
}) {
  const controls = useRunControls()
  const error =
    controls.answerError !== null &&
    controls.answerError.approvalId === target.approvalId
      ? controls.answerError.message
      : null
  const where =
    target.stepNumber === null ? "the end" : `step ${target.stepNumber}`
  // The name of the button is its text, then where it goes. The error also
  // goes to an alert outside the button, as a button reads its content as
  // plain text and drops the alert role inside it.
  return (
    <>
      <button
        type="button"
        {...marks}
        onClick={onJump}
        className="bar-in mb-2 flex h-10 w-full items-center gap-2 rounded-full border bg-card pr-3 pl-2 text-left shadow-sm transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-attn-soft text-attn [&_svg]:size-3.5">
          <ShieldQuestionIcon aria-hidden />
        </span>
        <span className="min-w-0 truncate text-ui font-medium">
          {target.title}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-xs whitespace-nowrap",
            error === null ? "text-muted-foreground" : "text-destructive",
          )}
        >
          {error ?? "Waits for you"}
        </span>
        <span className="sr-only">Go to {where}</span>
        <ArrowDownIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      </button>
      <span role="alert" className="sr-only">
        {error}
      </span>
    </>
  )
}

function FailedBar({
  target,
  onJump,
  marks,
}: {
  target: PinnedTarget & { kind: "failed" }
  onJump: () => void
  marks: BarMarks
}) {
  const controls = useRunControls()
  const { stepNumber } = target
  const error = controls.retryError
  const jump =
    stepNumber === null ? "Jump to the end" : `Jump to step ${stepNumber}`
  return (
    <div
      {...marks}
      className="bar-in mb-2 flex items-center gap-2.5 rounded-xl border bg-card py-2 pr-2 pl-3 shadow-sm"
    >
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-destructive/10 text-destructive [&_svg]:size-4">
        <CircleXIcon />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui leading-5 font-medium">
          {target.title}
        </div>
        {error !== null ? (
          <div
            role="alert"
            className="truncate text-xs leading-4 text-destructive"
          >
            {error}
          </div>
        ) : (
          <div className="truncate text-xs leading-4 text-muted-foreground">
            {target.detail}
          </div>
        )}
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0 text-muted-foreground"
        aria-label={jump}
        onClick={onJump}
      >
        <ArrowDownIcon />
        <span className="hidden @md/composer:inline">{jump}</span>
      </Button>
      <Button
        size="sm"
        disabled={controls.retrying !== null}
        onClick={() => controls.retry(target.from)}
      >
        <RotateCcwIcon />
        {target.from === "start"
          ? "Retry from the start"
          : `Retry from step ${stepNumber}`}
      </Button>
    </div>
  )
}
