import { ChevronRightIcon } from "lucide-react"
import * as React from "react"

import { panelMotion } from "./panel-motion"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

/**
 * The work of one reply, as a line that opens to a timeline of steps. The
 * reply stays outside it, so the work reads as secondary.
 */
export function ChainOfThought({
  className,
  ...props
}: React.ComponentProps<typeof Collapsible>) {
  return (
    <Collapsible
      data-slot="chain-of-thought"
      className={cn("flex w-full min-w-0 flex-col", className)}
      {...props}
    />
  )
}

/**
 * Text that keeps the room of `text` when it is wider than the content, so a
 * count that gains a digit does not move what follows it. The room is
 * invisible and not read out.
 */
export function Reserve({
  text,
  className,
  children,
}: {
  text?: string | null
  className?: string
  children: React.ReactNode
}) {
  return (
    <span className={cn("inline-grid", className)}>
      {text != null && (
        <span aria-hidden className="invisible col-start-1 row-start-1">
          {text}
        </span>
      )}
      <span className="col-start-1 row-start-1">{children}</span>
    </span>
  )
}

/** The line that opens the timeline: "Worked for 1m 1s · 5 calls". */
export function ChainOfThoughtHeader({
  children,
  meta,
  reserve,
  className,
}: {
  children: React.ReactNode
  meta?: React.ReactNode
  /**
   * The widest text that `meta` will take for a while ("99 calls"). The line
   * keeps the room of it, so a count that gains a digit does not move the
   * chevron. Invisible, and not read out.
   */
  reserve?: string | null
  className?: string
}) {
  return (
    <CollapsibleTrigger
      data-slot="chain-of-thought-header"
      className={cn(
        "group/cot -mx-1.5 flex h-7 w-fit max-w-full items-center gap-1.5 rounded-md px-1.5 text-left text-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
      {meta && (
        <>
          <span aria-hidden className="text-muted-foreground/50">
            ·
          </span>
          <Reserve text={reserve} className="shrink-0 num">
            {meta}
          </Reserve>
        </>
      )}
      <ChevronRightIcon
        aria-hidden
        className="size-3.5 shrink-0 opacity-70 transition-transform duration-200 group-data-[panel-open]/cot:rotate-90"
      />
    </CollapsibleTrigger>
  )
}

/**
 * The timeline. It stays in the page while closed, so the find of the
 * browser reaches it and opens it.
 */
export function ChainOfThoughtContent({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <CollapsibleContent hiddenUntilFound className={panelMotion}>
      <div className={cn("flex flex-col pt-2 pb-1", className)}>{children}</div>
    </CollapsibleContent>
  )
}

/**
 * One step of the timeline: an icon in the gutter, a line down to the next
 * step, and the content. An active step has the full text color. Steps can
 * sit in groups (`group/steps`), as the turns of a reply: the line stops at
 * the last step of the last group.
 */
export function ChainOfThoughtStep({
  icon,
  status = "complete",
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  icon?: React.ReactNode
  status?: "complete" | "active"
  children: React.ReactNode
}) {
  return (
    <div
      data-status={status}
      className={cn("group/step relative flex gap-2.5", className)}
      {...props}
    >
      <div aria-hidden className="relative flex w-4 shrink-0 justify-center">
        <span
          className={cn(
            "flex h-6 items-center [&_svg]:size-3.5",
            status === "active" ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {icon ?? (
            <span className="size-1.5 rounded-full bg-current opacity-50" />
          )}
        </span>
        <span className="absolute top-[1.375rem] -bottom-0.5 w-px bg-border group-last/step:group-last/steps:hidden" />
      </div>
      <div
        className={cn(
          "min-w-0 flex-1 pb-2.5 text-sm leading-6 group-last/step:group-last/steps:pb-0",
          status === "active" ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {children}
      </div>
    </div>
  )
}

/** A group of steps in the timeline, as one turn of the model. */
export function ChainOfThoughtSteps({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div className={cn("group/steps flex flex-col", className)} {...props} />
  )
}
