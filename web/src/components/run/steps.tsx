import * as React from "react"
import {
  ArrowUpRightIcon,
  BrainIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  CircleXIcon,
  CopyIcon,
  CheckIcon,
  DatabaseIcon,
  FileTextIcon,
  GitPullRequestArrowIcon,
  GlobeIcon,
  LoaderCircleIcon,
  MailIcon,
  PenLineIcon,
  RotateCcwIcon,
  RouteIcon,
  SearchIcon,
  ShieldQuestionIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import type { Source, Step } from "@/lib/data"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Marker, MarkerContent } from "@/components/ui/marker"
import { Message, MessageContent, MessageFooter } from "@/components/ui/message"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"

export type Tone = "sans" | "mono" | "serif"

export type StepHandlers = {
  /** "inline": buttons sit at the step. "dock": the step shows facts only. */
  controls: "inline" | "dock"
  onApprove?: () => void
  onDeny?: () => void
  onRetry?: (from: "start" | "step") => void
  /** Receives the element whose visibility decides the pinned bar. */
  anchorRef?: (el: HTMLElement | null) => void
  tone?: Tone
}

/** How a live step is drawn while the demo plays it. */
export type LiveState = { tokens?: number; running?: boolean; seconds?: number }

export function tokenize(text: string) {
  return text.split(/(\{\d+\}|\s+)/).filter((t) => t !== "")
}

function toolIcon(tool: string) {
  if (tool.includes("search")) return <SearchIcon />
  if (tool.startsWith("fetch") || tool.startsWith("rss")) return <GlobeIcon />
  if (tool.startsWith("memory") || tool.startsWith("kv"))
    return <DatabaseIcon />
  if (tool.startsWith("github")) return <GitPullRequestArrowIcon />
  if (tool.startsWith("ci")) return <WorkflowIcon />
  if (tool.startsWith("mail")) return <MailIcon />
  return <WrenchIcon />
}

/* ------------------------------------------------------------------
   Step shell: number gutter, content, and a meta column that shows
   duration and cost without a click. Custom: AI Elements has no part
   for per-step time and cost.
------------------------------------------------------------------ */

function StepMeta({
  step,
  live,
  onToggle,
  open,
}: {
  step: Step
  live?: LiveState
  open: boolean
  onToggle?: () => void
}) {
  const streaming = live && (live.tokens !== undefined || live.running)
  const dur = streaming ? `${(live.seconds ?? 0).toFixed(1)}s` : step.dur
  return (
    <div
      data-slot="step-meta"
      className="flex flex-col items-end gap-0.5 text-xs leading-5 text-muted-foreground num"
    >
      {step.state === "approval" ? (
        <div className="whitespace-nowrap text-attn">{step.dur}</div>
      ) : (
        <div className="flex items-baseline justify-end whitespace-nowrap">
          <span className={cn("w-16 text-right", streaming && "text-live")}>
            {dur}
          </span>
          <span className="w-16 text-right">{streaming ? "" : step.cost}</span>
        </div>
      )}
      {step.tokens && !streaming && !step.tokens.includes(" in · ") && (
        <span className="text-[0.6875rem] leading-4 whitespace-nowrap text-muted-foreground/80">
          {step.tokens}
        </span>
      )}
      {step.tokens && !streaming && step.tokens.includes(" in · ") && (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="-mr-1 inline-flex items-center gap-0.5 rounded-sm pl-1 text-[0.6875rem] leading-4 whitespace-nowrap text-muted-foreground/80 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {step.tokens}
          <ChevronRightIcon
            className={cn("size-3 transition-transform", open && "rotate-90")}
          />
        </button>
      )}
      {streaming && (
        <span className="shimmer text-[0.6875rem] leading-4 text-live">
          streaming
        </span>
      )}
    </div>
  )
}

function StepShell({
  step,
  live,
  children,
}: {
  step: Step
  live?: LiveState
  children: React.ReactNode
}) {
  const [open, setOpen] = React.useState(false)
  const streaming = live && (live.tokens !== undefined || live.running)
  const inlineBits = [
    streaming ? `${(live?.seconds ?? 0).toFixed(1)}s` : step.dur,
    streaming ? "streaming" : step.state === "approval" ? undefined : step.cost,
    streaming ? undefined : step.tokens,
  ].filter(Boolean)
  const [tin, tout] = (step.tokens ?? "").split(" · ")
  return (
    <div
      data-slot="step"
      data-step={step.n}
      className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3 @xl/tr:grid-cols-[1.5rem_minmax(0,1fr)_8.5rem]"
    >
      <span className="pt-px text-right font-mono text-[0.6875rem] leading-5 text-muted-foreground/70 num select-none">
        {step.n}
      </span>
      <div className="min-w-0">
        {children}
        {open && step.tokens?.includes(" in · ") && (
          <dl className="mt-2.5 grid grid-cols-[4rem_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border bg-subtle px-3 py-2.5 text-xs leading-5 text-muted-foreground">
            <dt>Input</dt>
            <dd>
              <span className="text-foreground num">
                {tin?.replace(" in", "")} tokens.
              </span>{" "}
              The system prompt, the task and every earlier step.
            </dd>
            <dt>Output</dt>
            <dd>
              <span className="text-foreground num">
                {tout?.replace(" out", "")} tokens.
              </span>{" "}
              The text of this step.
            </dd>
          </dl>
        )}
        {inlineBits.length > 0 && (
          <div
            className={cn(
              "mt-1 text-xs leading-5 text-muted-foreground num @xl/tr:hidden",
              streaming && "text-live"
            )}
          >
            {inlineBits.join(" · ")}
          </div>
        )}
      </div>
      <div className="hidden @xl/tr:block">
        <StepMeta
          step={step}
          live={live}
          open={open}
          onToggle={() => setOpen((v) => !v)}
        />
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------
   Inline citation (AI Elements: Inline Citation, on Hover Card)
------------------------------------------------------------------ */

function Citation({ source }: { source: Source }) {
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={10}
        closeDelay={100}
        render={
          <Button
            variant="secondary"
            size="xs"
            className="mx-0.5 h-[1.125rem] rounded-full px-1.5 align-[0.08em] font-sans text-[0.6875rem] font-normal text-muted-foreground"
          />
        }
      >
        {source.host}
      </HoverCardTrigger>
      <HoverCardContent className="flex w-64 flex-col gap-1">
        <div className="font-medium">{source.title}</div>
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer"
          className="truncate text-xs text-muted-foreground underline underline-offset-3 hover:text-foreground"
        >
          {source.url.replace("https://", "")}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </HoverCardContent>
    </HoverCard>
  )
}

function Prose({
  text,
  cites,
  shown,
}: {
  text: string
  cites?: Source[]
  shown?: number
}) {
  const tokens = tokenize(text)
  const visible = shown === undefined ? tokens : tokens.slice(0, shown)
  const out: React.ReactNode[] = []
  let buf = ""
  visible.forEach((t, i) => {
    const m = /^\{(\d+)\}$/.exec(t)
    if (m) {
      if (buf) out.push(buf)
      buf = ""
      const source = cites?.find((c) => c.n === Number(m[1]))
      if (source) out.push(<Citation key={i} source={source} />)
    } else {
      buf += t
    }
  })
  if (buf) out.push(buf)
  return <>{out}</>
}

function CopyAction({ text }: { text: string }) {
  const [copied, setCopied] = React.useState(false)
  React.useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={copied ? "Copied" : "Copy text"}
      className="text-muted-foreground"
      onClick={() => {
        navigator.clipboard
          ?.writeText(text.replace(/\{\d+\}/g, ""))
          .catch(() => {})
        setCopied(true)
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  )
}

/* ------------------------------------------------------------------
   Step kinds
------------------------------------------------------------------ */

function IoBlock({
  label,
  value,
  destructive,
}: {
  label: string
  value: string
  destructive?: boolean
}) {
  return (
    <CodeBlock
      size="sm"
      variant={destructive ? "destructive" : "default"}
      className="bg-background"
    >
      <CodeBlockHeader>
        <CodeBlockTitle>{label}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={value} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap className="max-h-56">
        {value}
      </CodeBlockContent>
    </CodeBlock>
  )
}

function ToolTitle({ step, verb }: { step: Step; verb?: string }) {
  return (
    <TraceTitle>
      {verb && <span>{verb} </span>}
      <span className="font-mono text-[0.8125rem] font-medium text-foreground in-data-[status=error]:text-destructive">
        {step.tool}
      </span>{" "}
      <span className="font-mono text-[0.8125rem]">{step.arg}</span>
    </TraceTitle>
  )
}

function ApprovalCard({ step, h }: { step: Step; h: StepHandlers }) {
  const a = step.approval!
  const [body, setBody] = React.useState(false)
  const lines = a.body.split("\n")
  return (
    <div
      data-slot="approval-card"
      data-approval-card
      className="overflow-hidden rounded-xl border bg-card shadow-xs"
    >
      {/* AI Elements: Confirmation. An Item outside Trace. */}
      <Item size="sm" className="rounded-none border-0 px-3.5 pt-3 pb-2.5">
        <ItemMedia variant="icon" className="bg-attn-soft text-attn">
          <ShieldQuestionIcon />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{a.question}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            <span className="font-mono text-[0.8125rem] text-foreground">
              {step.tool}
            </span>{" "}
            · {a.effect}
          </ItemDescription>
        </ItemContent>
      </Item>
      <dl className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 border-t px-3.5 py-3 text-[0.8125rem] leading-5">
        {a.fields.map((f) => (
          <React.Fragment key={f.label}>
            <dt className="text-muted-foreground">{f.label}</dt>
            <dd
              className={cn(
                "text-foreground",
                f.mono && "font-mono text-xs leading-5"
              )}
            >
              {f.value}
            </dd>
          </React.Fragment>
        ))}
        <dt className="text-muted-foreground">Body</dt>
        <dd className="min-w-0">
          <pre className="font-sans whitespace-pre-wrap text-foreground">
            {(body ? lines : lines.slice(0, 2)).join("\n")}
          </pre>
          <button
            type="button"
            onClick={() => setBody((v) => !v)}
            className="mt-1 rounded-sm text-xs text-muted-foreground underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {body ? "Show less" : `Show ${lines.length - 2} more lines`}
          </button>
        </dd>
        <dt className="text-muted-foreground">Why</dt>
        <dd className="text-muted-foreground">"{a.why}"</dd>
      </dl>
      {h.controls === "inline" ? (
        <div
          ref={h.anchorRef}
          data-slot="approval-actions"
          className="flex flex-wrap items-center justify-end gap-2 border-t bg-subtle px-3.5 py-2.5"
        >
          <span className="mr-auto text-xs text-muted-foreground">
            The run waits until you answer.
          </span>
          <Button size="sm" variant="outline" onClick={h.onDeny}>
            Deny
          </Button>
          <Button size="sm" onClick={h.onApprove}>
            Approve
          </Button>
        </div>
      ) : (
        <div className="border-t bg-subtle px-3.5 py-2 text-xs text-muted-foreground">
          Answer in the dock below.
        </div>
      )}
    </div>
  )
}

function ToolStep({
  step,
  live,
  h,
}: {
  step: Step
  live?: LiveState
  h: StepHandlers
}) {
  if (live?.running) {
    return (
      <Trace>
        <TraceLine status="running">
          <TraceIcon>{toolIcon(step.tool!)}</TraceIcon>
          <ToolTitle step={step} verb="Running" />
        </TraceLine>
      </Trace>
    )
  }
  if (step.state === "approval") {
    return <ApprovalCard step={step} h={h} />
  }
  if (step.state === "error") {
    const err = step.error!
    return (
      <div className="flex flex-col gap-2.5">
        {/* AI Elements: Tool with status error, and Stack Trace. */}
        <Trace>
          <TraceCollapsible defaultOpen>
            <TraceCollapsibleTrigger>
              <TraceLine status="error">
                <TraceIcon>
                  <CircleXIcon />
                </TraceIcon>
                <ToolTitle step={step} verb="Failed" />
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent className="flex flex-col gap-2">
              <div className="flex flex-col gap-2 rounded-md bg-muted p-3 font-mono text-xs leading-5">
                <p className="text-destructive">{err.message}</p>
                <ol>
                  {err.frames.map((f) => (
                    <li
                      key={f}
                      className={
                        f.includes("node_modules")
                          ? undefined
                          : "text-foreground"
                      }
                    >
                      {f}
                    </li>
                  ))}
                </ol>
              </div>
              {step.input && <IoBlock label="Input" value={step.input} />}
            </TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
        {h.controls === "inline" && (
          <Item
            variant="outline"
            size="sm"
            ref={h.anchorRef as React.Ref<HTMLDivElement>}
            data-slot="retry-actions"
            className="bg-card"
          >
            <ItemMedia
              variant="icon"
              className="bg-destructive/10 text-destructive"
            >
              <RotateCcwIcon />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>The run stopped at step {step.n}</ItemTitle>
              <ItemDescription>
                Steps 1 to {step.n! - 1} are kept. A retry from this step reuses
                them.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                size="sm"
                variant="outline"
                onClick={() => h.onRetry?.("start")}
              >
                Retry from the start
              </Button>
              <Button size="sm" onClick={() => h.onRetry?.("step")}>
                Retry from step {step.n}
              </Button>
            </ItemActions>
          </Item>
        )}
      </div>
    )
  }
  if (step.state === "denied") {
    return (
      <Trace>
        <TraceLine>
          <TraceIcon>{toolIcon(step.tool!)}</TraceIcon>
          <ToolTitle step={step} verb="Denied" />
          <TraceDescription>{step.result}</TraceDescription>
        </TraceLine>
      </Trace>
    )
  }
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>{toolIcon(step.tool!)}</TraceIcon>
            <ToolTitle step={step} />
            <TraceDescription className="hidden @md/tr:inline">
              {step.result}
            </TraceDescription>
            {step.reused && (
              <TraceDescription className="rounded-full border px-1.5 text-[0.6875rem] leading-4">
                reused
              </TraceDescription>
            )}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          {step.input && <IoBlock label="Input" value={step.input} />}
          {step.output && <IoBlock label="Output" value={step.output} />}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

function ReasoningStep({ step, live }: { step: Step; live?: LiveState }) {
  const running = live?.tokens !== undefined
  const [open, setOpen] = React.useState<boolean>()
  const text = step.text ?? ""
  const shown = running ? tokenize(text).slice(0, live!.tokens).join("") : text
  return (
    <Trace>
      <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine status={running ? "running" : undefined}>
            <TraceIcon>
              {running ? (
                <LoaderCircleIcon className="animate-spin" />
              ) : (
                <BrainIcon />
              )}
            </TraceIcon>
            <TraceTitle>
              <span className="font-medium text-foreground">
                {running ? "Thinking" : "Thought"}
              </span>
              {!running && <span className="ml-2">{text}</span>}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="whitespace-pre-wrap">
          {shown}
          {running && <span className="caret" />}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

function TextStep({
  step,
  live,
  tone,
}: {
  step: Step
  live?: LiveState
  tone?: Tone
}) {
  const streaming = live?.tokens !== undefined
  return (
    <Message>
      <MessageContent className="gap-1.5">
        <p
          className={cn(
            "text-foreground",
            tone === "serif"
              ? "font-serif text-[1.0625rem] leading-7"
              : tone === "mono"
                ? "font-mono text-xs leading-5"
                : "text-sm leading-6"
          )}
        >
          <Prose
            text={step.text ?? ""}
            cites={step.cites}
            shown={streaming ? live!.tokens : undefined}
          />
          {streaming && <span className="caret" />}
        </p>
        {!streaming && step.cites && step.cites.length > 0 && (
          <SourcesLine sources={step.cites} />
        )}
        {!streaming && (
          <MessageFooter className="absolute -bottom-6 -left-1.5 z-10 h-6 rounded-md bg-background px-0 opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100">
            <CopyAction text={step.text ?? ""} />
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  )
}

/** AI Elements: Sources. */
function SourcesLine({ sources }: { sources: Source[] }) {
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <GlobeIcon />
            </TraceIcon>
            <TraceTitle>
              Used {sources.length}{" "}
              {sources.length === 1 ? "source" : "sources"}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace>
            {sources.map((s) => (
              <a key={s.url} href={s.url} target="_blank" rel="noreferrer">
                <TraceLine>
                  <TraceIcon>
                    <GlobeIcon />
                  </TraceIcon>
                  <TraceTitle>
                    {s.title}
                    <span className="sr-only"> (opens in a new tab)</span>
                  </TraceTitle>
                  <TraceIcon>
                    <ArrowUpRightIcon />
                  </TraceIcon>
                </TraceLine>
              </a>
            ))}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

/** AI Elements: Plan. */
function PlanStep({ step }: { step: Step }) {
  const plan = step.plan!
  return (
    <Trace>
      <TraceCollapsible defaultOpen>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <RouteIcon />
            </TraceIcon>
            <TraceTitle>
              <span className="font-medium text-foreground">{plan.title}</span>
            </TraceTitle>
            <TraceDescription>
              {plan.done} of {plan.items.length} done
            </TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent keepMounted>
          <Trace>
            {plan.items.map((it) => (
              <TraceLine
                key={it.label}
                status={
                  it.state === "pending"
                    ? "pending"
                    : it.state === "running"
                      ? "running"
                      : undefined
                }
              >
                <TraceIcon
                  className={it.state === "running" ? "text-live" : undefined}
                >
                  {it.state === "done" ? (
                    <CircleCheckIcon />
                  ) : it.state === "running" ? (
                    <CircleDotIcon />
                  ) : (
                    <CircleIcon />
                  )}
                </TraceIcon>
                <TraceTitle>{it.label}</TraceTitle>
              </TraceLine>
            ))}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

/** AI Elements: Chain of Thought. A summary that opens into the steps. */
function GroupStep({ step }: { step: Step }) {
  const g = step.group!
  const icon = {
    search: <SearchIcon />,
    fetch: <FileTextIcon />,
    memory: <DatabaseIcon />,
    text: <PenLineIcon />,
  }
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <CircleCheckIcon />
            </TraceIcon>
            <TraceTitle>
              <span className="font-medium text-foreground">{g.label}</span>
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent keepMounted>
          <Trace>
            {g.items.map((it) => (
              <TraceLine key={it.label}>
                <TraceIcon>{icon[it.icon]}</TraceIcon>
                <TraceTitle>{it.label}</TraceTitle>
                <TraceDescription>{it.dur}</TraceDescription>
              </TraceLine>
            ))}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

export function StepView({
  step,
  live,
  h,
}: {
  step: Step
  live?: LiveState
  h: StepHandlers
}) {
  if (step.kind === "marker") {
    return (
      <Marker variant="separator" className="text-xs">
        <MarkerContent>{step.text}</MarkerContent>
      </Marker>
    )
  }
  if (step.kind === "user") {
    return (
      <Message align="end">
        <MessageContent>
          <Bubble align="end" variant="muted">
            <BubbleContent>{step.text}</BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
    )
  }
  return (
    <StepShell step={step} live={live}>
      {step.kind === "text" && (
        <TextStep step={step} live={live} tone={h.tone} />
      )}
      {step.kind === "reasoning" && <ReasoningStep step={step} live={live} />}
      {step.kind === "tool" && <ToolStep step={step} live={live} h={h} />}
      {step.kind === "plan" && <PlanStep step={step} />}
      {step.kind === "group" && <GroupStep step={step} />}
    </StepShell>
  )
}

/** The line that shows while the agent works on its next step. AI Elements: shimmer on a Trace line. */
export function ThinkingLine({ n }: { n?: number }) {
  return (
    <div className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3">
      <span className="pt-px text-right font-mono text-[0.6875rem] leading-5 text-muted-foreground/70 num">
        {n}
      </span>
      <Trace>
        <TraceLine status="running">
          <TraceIcon>
            <LoaderCircleIcon className="animate-spin" />
          </TraceIcon>
          <TraceTitle>Thinking</TraceTitle>
        </TraceLine>
      </Trace>
    </div>
  )
}
