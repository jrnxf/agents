import * as React from "react"

import { panelMotion } from "./panel-motion"
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible"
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
