import * as React from "react"

import { cn } from "@/lib/utils"
import type { Step } from "@/lib/data"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import {
  StepView,
  ThinkingLine,
  tokenize,
  type LiveState,
  type StepHandlers,
} from "./steps"

type Pos = { i: number; k: number; t: number }

/**
 * Demo playback. Text arrives token by token. A tool call runs, then ends.
 * A queued steer message joins the transcript when the current step ends.
 */
export function usePlayback({
  script,
  playKey,
  queued,
  onTakeQueued,
  onEnd,
}: {
  script: Step[]
  playKey: string | number
  queued?: string | null
  onTakeQueued?: () => void
  onEnd?: () => void
}) {
  const [pos, setPos] = React.useState<Pos>({ i: 0, k: 0, t: 0 })
  const [steers, setSteers] = React.useState<{ after: number; text: string }[]>(
    []
  )
  const queuedRef = React.useRef(queued)
  queuedRef.current = queued
  const endRef = React.useRef(onEnd)
  endRef.current = onEnd
  const takeRef = React.useRef(onTakeQueued)
  takeRef.current = onTakeQueued
  const ended = React.useRef(false)

  React.useEffect(() => {
    setPos({ i: 0, k: 0, t: 0 })
    setSteers([])
    ended.current = false
  }, [playKey])

  React.useEffect(() => {
    const step = script[pos.i]
    if (!step) {
      if (!ended.current && script.length > 0) {
        ended.current = true
        endRef.current?.()
      }
      return
    }
    const next = () => {
      const q = queuedRef.current
      if (q) {
        setSteers((s) => [...s, { after: pos.i, text: q }])
        takeRef.current?.()
      }
      setPos({ i: pos.i + 1, k: 0, t: 0 })
    }
    let delay: number
    let fn: () => void
    if (step.kind === "text" || step.kind === "reasoning") {
      const tokens = tokenize(step.text ?? "")
      if (pos.k < tokens.length) {
        // Skip whitespace tokens so each tick shows a new word.
        let k = pos.k + 1
        while (k < tokens.length && /^\s+$/.test(tokens[k - 1] ?? "")) k++
        delay = 34 + ((pos.k * 37) % 5) * 14
        fn = () => setPos({ i: pos.i, k, t: pos.t + delay })
      } else {
        delay = 700
        fn = next
      }
    } else if (step.kind === "tool" && step.playMs) {
      if (pos.k === 0) {
        delay = 100
        const total = step.playMs
        fn = () =>
          setPos({ i: pos.i, k: pos.t + 100 >= total ? 1 : 0, t: pos.t + 100 })
      } else {
        delay = 450
        fn = next
      }
    } else {
      delay = 300
      fn = next
    }
    const timer = setTimeout(fn, delay)
    return () => clearTimeout(timer)
  }, [pos, script])

  const done = pos.i >= script.length
  const items: { step: Step; live?: LiveState }[] = []
  script.slice(0, pos.i).forEach((s, idx) => {
    items.push({ step: s })
    steers
      .filter((x) => x.after === idx)
      .forEach((x, j) =>
        items.push({
          step: { id: `steer-${idx}-${j}`, kind: "user", text: x.text },
        })
      )
  })
  const cur = script[pos.i]
  if (cur) {
    const seconds = pos.t / 1000
    if (cur.kind === "text" || cur.kind === "reasoning")
      items.push({ step: cur, live: { tokens: pos.k, seconds } })
    else if (cur.kind === "tool" && cur.playMs && pos.k === 0)
      items.push({ step: cur, live: { running: true, seconds } })
    else items.push({ step: cur })
  }
  return { items, done, current: cur }
}

export function Transcript({
  base,
  played,
  thinking,
  handlers,
  className,
  contentClassName,
}: {
  base: Step[]
  played?: { step: Step; live?: LiveState }[]
  /** Step number of the next step, shown with a shimmer line. */
  thinking?: number | false
  handlers: StepHandlers
  className?: string
  contentClassName?: string
}) {
  const all = [
    ...base.map((step) => ({ step, live: undefined as LiveState | undefined })),
    ...(played ?? []),
  ]
  return (
    <MessageScroller className={cn("@container/tr", className)}>
      <MessageScrollerViewport aria-label="Run transcript" className="px-5">
        <MessageScrollerContent
          className={cn(
            "mx-auto w-full max-w-3xl gap-4 py-5",
            contentClassName
          )}
        >
          {all.map(({ step, live }) => (
            <MessageScrollerItem
              key={step.id}
              messageId={step.id}
              className={cn(
                "[content-visibility:visible]",
                (step.kind === "marker" || step.kind === "user") && "py-1"
              )}
            >
              <StepView step={step} live={live} h={handlers} />
            </MessageScrollerItem>
          ))}
          {thinking !== false && thinking !== undefined && (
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
