import { ChevronRightIcon, WrenchIcon } from "lucide-react"
import * as React from "react"

import { panelMotion } from "./panel-motion"
import { Shimmer } from "./shimmer"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

/**
 * The states of a tool call in the `ai` package, kept local. Two are new:
 * "output-stopped" (a stop or a cut ended the call) and "output-cancelled"
 * (the run ended before an answer to its approval).
 */
export type ToolState =
  | "input-streaming"
  | "input-available"
  | "output-available"
  | "output-error"
  | "output-denied"
  | "output-stopped"
  | "output-cancelled"

/** A tool call: one quiet line that opens to its input and output. */
export function Tool({
  className,
  ...props
}: React.ComponentProps<typeof Collapsible>) {
  return (
    <Collapsible
      data-slot="tool"
      className={cn("flex w-full min-w-0 flex-col", className)}
      {...props}
    />
  )
}

/** True while the call runs. */
export function isLive(state: ToolState): boolean {
  return state === "input-streaming" || state === "input-available"
}

/**
 * The line of a call: the title, a short summary and its state. A state
 * pill shows only when the call did not end well. With no panel to open,
 * the line is plain text, not a button.
 */
export function ToolHeader({
  title,
  summary,
  icon,
  state,
  pill,
  meta,
  opens = true,
  wide = false,
  className,
  ...props
}: Omit<React.ComponentProps<typeof CollapsibleTrigger>, "title"> & {
  title: React.ReactNode
  summary?: React.ReactNode
  /** Pass null when the timeline step draws the icon. */
  icon?: React.ReactNode
  state: ToolState
  /** The words of the state pill, such as "Failed". */
  pill?: string
  meta?: React.ReactNode
  /** False when the call has nothing to show. */
  opens?: boolean
  /**
   * The line takes the full width, and the summary takes the room that is
   * left, so the meta and the chevron stay at the right edge while the
   * summary grows or the meta comes.
   */
  wide?: boolean
}) {
  const live = isLive(state)
  const line = (
    <>
      {icon !== null && (
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5">
          {icon ?? <WrenchIcon />}
        </span>
      )}
      <span className="shrink-0 text-foreground/85">
        {live ? <Shimmer duration={1.5}>{title}</Shimmer> : title}
      </span>
      {(summary || wide) && (
        <span
          className={cn(
            "min-w-0 truncate font-mono text-xs text-muted-foreground",
            wide && "flex-1",
          )}
        >
          {summary}
        </span>
      )}
      {meta && (
        <span className="shrink-0 text-xs text-muted-foreground num">
          {meta}
        </span>
      )}
      {pill && (
        <span
          className={cn(
            "shrink-0 rounded-full px-1.5 text-[0.6875rem] leading-[1.125rem] font-medium",
            state === "output-error"
              ? "bg-destructive/10 text-destructive"
              : "bg-muted text-muted-foreground group-hover/tool:bg-background",
          )}
        >
          {pill}
        </span>
      )}
    </>
  )
  const shape = cn(
    "-ml-1.5 flex min-h-6 max-w-[calc(100%+0.375rem)] items-center gap-2 rounded-md px-1.5 text-left text-sm",
    wide ? "w-[calc(100%+0.375rem)]" : "w-fit",
  )
  if (!opens) {
    return (
      <div data-slot="tool-header" className={cn(shape, className)}>
        {line}
      </div>
    )
  }
  return (
    <CollapsibleTrigger
      data-slot="tool-header"
      className={cn(
        shape,
        "group/tool transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 data-[panel-open]:bg-muted/60",
        className,
      )}
      {...props}
    >
      {line}
      <ChevronRightIcon
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-200 group-data-[panel-open]/tool:rotate-90"
      />
    </CollapsibleTrigger>
  )
}

/** One line under the header, such as "you denied this call". */
export function ToolDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      className={cn("text-xs leading-5 text-muted-foreground", className)}
      {...props}
    />
  )
}

export function ToolContent({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <CollapsibleContent className={panelMotion}>
      <div className={cn("flex min-w-0 flex-col gap-2 pt-1.5 pb-1", className)}>
        {children}
      </div>
    </CollapsibleContent>
  )
}

function Block({
  title,
  children,
  tone,
}: {
  title: string
  children: React.ReactNode
  tone?: "error"
}) {
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card">
      <h4 className="truncate px-3 pt-2 text-[0.6875rem] leading-4 font-medium text-muted-foreground">
        {title}
      </h4>
      <pre
        className={cn(
          "max-h-56 scroll-fade-xy overflow-auto px-3 pt-1 pb-2.5 font-mono text-xs leading-5 whitespace-pre",
          tone === "error" ? "text-destructive" : "text-foreground",
        )}
      >
        {children}
      </pre>
    </div>
  )
}

export function ToolInput({
  input,
  title = "Input",
}: {
  input: unknown
  title?: string
}) {
  return (
    <Block title={title}>
      {typeof input === "string" ? input : JSON.stringify(input, null, 2)}
    </Block>
  )
}

export function ToolOutput({
  output,
  errorText,
  title,
}: {
  output: React.ReactNode
  errorText?: string
  title?: string
}) {
  if (output == null && !errorText) return null
  return (
    <Block
      title={title ?? (errorText ? "Error" : "Result")}
      tone={errorText ? "error" : undefined}
    >
      {errorText ?? output}
    </Block>
  )
}
