import * as React from "react"
import {
  ArrowDownToLineIcon,
  ArrowUpIcon,
  CircleXIcon,
  CornerDownLeftIcon,
  RotateCcwIcon,
  ShieldQuestionIcon,
  SquareIcon,
  XIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import type { Agent, Run, RunStatus, Step } from "@/lib/data"
import { Button } from "@/components/ui/button"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import {
  MessageScrollerProvider,
  useMessageScroller,
} from "@/components/ui/message-scroller"
import { Progress } from "@/components/ui/progress"
import { Meter, StatusBadge } from "./status"
import type { Tone } from "./steps"
import { Transcript, usePlayback } from "./transcript"

export type RunViewProps = {
  run: Run
  agent: Agent
  base: Step[]
  script?: Step[]
  playKey?: string | number
  /** The run is live: show a "Thinking" line when the script ends. */
  live?: boolean
  controls: "inline-pinned" | "dock"
  queued?: string | null
  onSteer?: (text: string) => void
  onUnqueue?: () => void
  onTakeQueued?: () => void
  onApprove?: () => void
  onDeny?: () => void
  onRetry?: (from: "start" | "step") => void
  onCancel?: () => void
  onScriptEnd?: () => void
  onOpenAgent?: () => void
  /** Seconds since the page loaded. Drives the elapsed clock of a live run. */
  tick?: number
  stats?: {
    tokens: string
    context: number
    contextLabel: string
    planPct?: number
    resets?: string
  }
  tone?: Tone
  className?: string
}

function clock(seconds: number) {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${String(s).padStart(2, "0")}`
}

function Stat({ value, label }: { value: React.ReactNode; label: string }) {
  return (
    <span className="whitespace-nowrap text-muted-foreground">
      <span className="font-medium text-foreground num">{value}</span> {label}
    </span>
  )
}

/** AI Elements: Context, on Hover Card and Progress. */
function ContextChip({ percent, label }: { percent: number; label: string }) {
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={10}
        closeDelay={100}
        render={<Button variant="outline" size="xs" className="num" />}
      >
        {percent}% context
      </HoverCardTrigger>
      <HoverCardContent align="end" className="flex w-64 flex-col gap-3">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="font-medium">Context</span>
          <span className="text-muted-foreground num">{label}</span>
        </div>
        <Progress value={percent} aria-label="Context used" />
      </HoverCardContent>
    </HoverCard>
  )
}

export function RunHeader({
  run,
  agent,
  tick = 0,
  stats,
  onCancel,
  onOpenAgent,
  tone,
}: Pick<
  RunViewProps,
  "run" | "agent" | "tick" | "stats" | "onCancel" | "onOpenAgent" | "tone"
>) {
  const live = run.status === "running"
  const elapsed =
    run.elapsed !== undefined && live
      ? clock(Math.max(0, run.elapsed + tick))
      : run.dur.replace(" active", "")
  return (
    <header data-slot="run-header" className="shrink-0 border-b px-5 pt-3 pb-3">
      <div className="@container/rh mx-auto w-full max-w-3xl">
        <div className="flex min-h-7 items-center gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground">
            <button
              type="button"
              onClick={onOpenAgent}
              className="truncate rounded-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {agent.id}
            </button>
            <span className="text-muted-foreground/50">/</span>
            <span className="whitespace-nowrap text-foreground">
              run #{run.n}
            </span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {stats && (
              <ContextChip percent={stats.context} label={stats.contextLabel} />
            )}
            {(run.status === "running" || run.status === "waiting") &&
              onCancel && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-muted-foreground"
                  onClick={onCancel}
                >
                  <SquareIcon className="fill-current" />
                  Cancel run
                </Button>
              )}
          </div>
        </div>
        <h3
          className={cn(
            "mt-1 text-[0.9375rem] leading-6 font-medium tracking-[-0.005em] text-foreground",
            tone === "serif" && "font-serif text-xl leading-7 font-normal",
            tone === "mono" && "font-mono text-[0.8125rem] leading-5"
          )}
        >
          {run.title}
        </h3>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs leading-5">
          <StatusBadge status={run.status} />
          <Stat
            value={elapsed}
            label={
              live ? "elapsed" : run.status === "waiting" ? "active" : "total"
            }
          />
          {(stats?.tokens || run.tokens) && (
            <Stat value={stats?.tokens ?? run.tokens} label="tokens" />
          )}
          {agent.pool === "api" ? (
            <Stat value={run.cost} label="API credits" />
          ) : (
            <span className="inline-flex items-center gap-2 whitespace-nowrap text-muted-foreground">
              <span>
                <span className="font-medium text-foreground num">
                  {run.cost}
                </span>{" "}
                of plan window
              </span>
              <Meter
                value={stats?.planPct ?? parseInt(run.cost)}
                cap={40}
                className="w-16"
              />
              {stats?.resets && (
                <span className="hidden @2xl/rh:inline">
                  resets {stats.resets}
                </span>
              )}
            </span>
          )}
        </div>
      </div>
    </header>
  )
}

/* ------------------------------------------------------------------
   The steer composer. AI Elements: Prompt Input, on Input Group.
   The submit button is Stop while the run streams and the field is empty.
------------------------------------------------------------------ */

export function Composer({
  status,
  queued,
  nextStep,
  onSteer,
  onUnqueue,
  onStop,
  className,
}: {
  status: RunStatus
  queued?: string | null
  nextStep?: number
  onSteer?: (text: string) => void
  onUnqueue?: () => void
  onStop?: () => void
  className?: string
}) {
  const [text, setText] = React.useState("")
  const formRef = React.useRef<HTMLFormElement>(null)
  const running = status === "running"
  const waiting = status === "waiting"
  const stop = running && text.trim() === ""
  return (
    <form
      ref={formRef}
      className={className}
      onSubmit={(e) => {
        e.preventDefault()
        if (stop) return onStop?.()
        if (!text.trim()) return
        onSteer?.(text.trim())
        setText("")
      }}
    >
      <InputGroup className="rounded-xl bg-card shadow-xs">
        {queued && (
          <InputGroupAddon
            align="block-start"
            className="justify-start border-b px-3 py-2"
          >
            {/* Custom: a queued steer message. AI Elements "Queue" is the agent's todo list. */}
            <span
              data-slot="queued-steer"
              className="flex min-w-0 flex-1 items-center gap-2 text-xs font-normal text-muted-foreground"
            >
              <CornerDownLeftIcon className="size-3.5 shrink-0" />
              <span className="shrink-0">
                {waiting
                  ? "Note for your answer"
                  : `Queued for step ${nextStep ?? "next"}`}
              </span>
              <span className="truncate text-foreground">"{queued}"</span>
            </span>
            <InputGroupButton
              size="icon-xs"
              aria-label="Remove the queued message"
              onClick={onUnqueue}
            >
              <XIcon />
            </InputGroupButton>
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault()
              if (text.trim()) formRef.current?.requestSubmit()
            }
          }}
          placeholder={
            waiting
              ? "Add a note. The agent reads it with your answer."
              : "Steer the run. The agent reads your message at its next step."
          }
          className="min-h-9 px-3 pt-2.5 pb-1 text-sm"
        />
        <InputGroupAddon align="block-end" className="px-2 pt-0.5 pb-2">
          <span className="hidden items-center gap-1.5 pl-1 text-[0.6875rem] font-normal text-muted-foreground @md/composer:flex">
            <Kbd>Enter</Kbd> sends
            <span className="text-muted-foreground/40">·</span>
            <Kbd>Shift</Kbd>
            <Kbd>Enter</Kbd> new line
          </span>
          <InputGroupButton
            type="submit"
            size="icon-sm"
            variant={stop ? "outline" : "default"}
            className="ml-auto size-7 rounded-full aria-disabled:pointer-events-none aria-disabled:opacity-40"
            aria-disabled={!stop && text.trim() === ""}
            aria-label={stop ? "Cancel the run" : "Send"}
            title={stop ? "Cancel the run" : "Send"}
          >
            {stop ? (
              <SquareIcon className="size-3 fill-current" />
            ) : (
              <ArrowUpIcon />
            )}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  )
}

/** The compact bar that takes over when the approval card leaves the frame. */
function PinnedBar({
  kind,
  title,
  detail,
  stepN,
  onJump,
  onApprove,
  onDeny,
  onRetry,
}: {
  kind: "approval" | "failed"
  title: string
  detail: string
  stepN?: number
  onJump: () => void
  onApprove?: () => void
  onDeny?: () => void
  onRetry?: (from: "start" | "step") => void
}) {
  return (
    <div
      data-slot="pinned-bar"
      className="bar-in mb-2 flex items-center gap-2.5 rounded-xl border bg-card py-2 pr-2 pl-3 shadow-sm"
    >
      <span
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-md [&_svg]:size-4",
          kind === "approval"
            ? "bg-attn-soft text-attn"
            : "bg-destructive/10 text-destructive"
        )}
      >
        {kind === "approval" ? <ShieldQuestionIcon /> : <CircleXIcon />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[0.8125rem] leading-5 font-medium">
          {title}
        </div>
        <div className="truncate text-xs leading-4 text-muted-foreground">
          {detail}
        </div>
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0 text-muted-foreground"
        onClick={onJump}
      >
        <ArrowDownToLineIcon />
        <span className="hidden @md/composer:inline">Jump to step {stepN}</span>
      </Button>
      {kind === "approval" ? (
        <>
          <Button variant="outline" size="sm" onClick={onDeny}>
            Deny
          </Button>
          <Button size="sm" onClick={onApprove}>
            Approve
          </Button>
        </>
      ) : (
        <Button size="sm" onClick={() => onRetry?.("step")}>
          <RotateCcwIcon />
          Retry from step {stepN}
        </Button>
      )}
    </div>
  )
}

function Dock(props: RunViewProps & { pending?: Step; nextStep?: number }) {
  const { run, pending, queued } = props
  const row = "flex flex-wrap items-center gap-2.5"
  if (run.status === "waiting" && pending?.approval) {
    return (
      <div className="flex flex-col gap-2.5">
        <div className={row}>
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-attn-soft text-attn [&_svg]:size-4">
            <ShieldQuestionIcon />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[0.8125rem] leading-5 font-medium">
              {pending.approval.question}
            </div>
            <div className="truncate text-xs leading-4 text-muted-foreground">
              {pending.approval.effect}
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={props.onDeny}>
            Deny
          </Button>
          <Button size="sm" onClick={props.onApprove}>
            Approve
          </Button>
        </div>
        <Composer
          status="waiting"
          queued={queued}
          onSteer={props.onSteer}
          onUnqueue={props.onUnqueue}
        />
      </div>
    )
  }
  if (run.status === "failed" && pending) {
    return (
      <div className={row}>
        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-destructive/10 text-destructive [&_svg]:size-4">
          <CircleXIcon />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[0.8125rem] leading-5 font-medium">
            The run failed at step {pending.n}
          </div>
          <div className="truncate text-xs leading-4 text-muted-foreground">
            Steps 1 to {pending.n! - 1} are kept. A retry from step {pending.n}{" "}
            reuses them.
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => props.onRetry?.("start")}
        >
          Retry from the start
        </Button>
        <Button size="sm" onClick={() => props.onRetry?.("step")}>
          <RotateCcwIcon />
          Retry from step {pending.n}
        </Button>
      </div>
    )
  }
  if (run.status === "running") {
    return (
      <Composer
        status="running"
        queued={queued}
        nextStep={props.nextStep}
        onSteer={props.onSteer}
        onUnqueue={props.onUnqueue}
        onStop={props.onCancel}
      />
    )
  }
  return null
}

function RunViewInner(props: RunViewProps) {
  const { run, agent, base, script = [], controls } = props
  const { items, done, current } = usePlayback({
    script,
    playKey: props.playKey ?? run.id,
    queued: run.status === "running" ? props.queued : null,
    onTakeQueued: props.onTakeQueued,
    onEnd: props.onScriptEnd,
  })
  const { scrollToMessage } = useMessageScroller()

  const all = [...base, ...items.map((x) => x.step)]
  const pending = [...all]
    .reverse()
    .find((s) => s.state === "approval" || s.state === "error")
  const lastN = [...all].reverse().find((s) => s.n !== undefined)?.n ?? 0
  const nextStep = current?.n !== undefined ? current.n + 1 : lastN + 1

  // The pinned bar: watch the inline buttons. Show the bar when they leave the frame.
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null)
  const [inView, setInView] = React.useState(true)
  React.useEffect(() => {
    if (!anchor) return
    const root = anchor.closest<HTMLElement>(
      "[data-slot=message-scroller-viewport]"
    )
    const io = new IntersectionObserver(
      ([entry]) =>
        setInView(
          !!entry && entry.isIntersecting && entry.intersectionRatio >= 0.6
        ),
      { root, threshold: [0, 0.6, 1] }
    )
    io.observe(anchor)
    return () => io.disconnect()
  }, [anchor])

  const actionable =
    pending &&
    ((run.status === "waiting" && pending.state === "approval") ||
      (run.status === "failed" && pending.state === "error"))
  const showBar =
    controls === "inline-pinned" && actionable && anchor && !inView
  const showComposer =
    controls === "inline-pinned" &&
    (run.status === "running" || run.status === "waiting")
  const showDock =
    controls === "dock" && (run.status === "running" || actionable)

  return (
    <div
      data-slot="run-view"
      data-controls={controls}
      data-run-status={run.status}
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-col bg-background",
        props.className
      )}
    >
      <RunHeader
        run={run}
        agent={agent}
        tick={props.tick}
        stats={props.stats}
        onCancel={props.onCancel}
        onOpenAgent={props.onOpenAgent}
        tone={props.tone}
      />
      <Transcript
        base={base}
        played={items}
        thinking={
          props.live && run.status === "running" && done ? lastN + 1 : false
        }
        handlers={{
          controls: controls === "dock" ? "dock" : "inline",
          onApprove: props.onApprove,
          onDeny: props.onDeny,
          onRetry: props.onRetry,
          anchorRef: setAnchor,
          tone: props.tone,
        }}
        className="min-h-0 flex-1"
      />
      {(showBar || showComposer || showDock) && (
        <div
          data-slot={controls === "dock" ? "dock" : "composer-area"}
          className={cn(
            "@container/composer shrink-0 px-5 pb-4",
            controls === "dock" ? "border-t bg-subtle pt-3" : "pt-1"
          )}
        >
          <div className="mx-auto w-full max-w-3xl">
            {showBar && pending && (
              <PinnedBar
                kind={pending.state === "approval" ? "approval" : "failed"}
                title={
                  pending.approval?.question ??
                  `The run failed at step ${pending.n}`
                }
                detail={
                  pending.approval?.effect ??
                  `Steps 1 to ${pending.n! - 1} are kept.`
                }
                stepN={pending.n}
                onJump={() =>
                  scrollToMessage(pending.id, {
                    align: "end",
                    behavior: "smooth",
                  })
                }
                onApprove={props.onApprove}
                onDeny={props.onDeny}
                onRetry={props.onRetry}
              />
            )}
            {showComposer && (
              <Composer
                status={run.status}
                queued={props.queued}
                nextStep={nextStep}
                onSteer={props.onSteer}
                onUnqueue={props.onUnqueue}
                onStop={props.onCancel}
              />
            )}
            {showDock && (
              <Dock {...props} pending={pending} nextStep={nextStep} />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function RunView(props: RunViewProps) {
  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <RunViewInner {...props} />
    </MessageScrollerProvider>
  )
}
