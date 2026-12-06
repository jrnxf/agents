import { ChevronDownIcon, PaperclipIcon } from "lucide-react"
import * as React from "react"

import { panelMotion } from "./panel-motion"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

export type QueueMessage = { id: string; text: string; files: string[] }

export function Queue({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex flex-col gap-1 rounded-xl border bg-background px-2 pt-1.5 pb-1.5 shadow-xs",
        className,
      )}
      {...props}
    />
  )
}

export function QueueSection({
  defaultOpen = true,
  ...props
}: React.ComponentProps<typeof Collapsible>) {
  return <Collapsible defaultOpen={defaultOpen} {...props} />
}

export function QueueSectionTrigger({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <CollapsibleTrigger
      className={cn(
        "group/qs flex w-full items-center justify-between rounded-md px-1.5 py-1 text-left text-xs font-normal text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
    >
      {children}
    </CollapsibleTrigger>
  )
}

export function QueueSectionLabel({
  count,
  label,
  icon,
}: {
  count?: number
  label: string
  icon?: React.ReactNode
}) {
  return (
    <span className="flex items-center gap-1.5">
      <ChevronDownIcon className="size-3.5 -rotate-90 transition-transform group-data-[panel-open]/qs:rotate-0" />
      {icon}
      <span>
        {count !== undefined && <span className="num">{count} </span>}
        {label}
      </span>
    </span>
  )
}

export function QueueSectionContent({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <CollapsibleContent className={panelMotion}>
      <div className={className}>{children}</div>
    </CollapsibleContent>
  )
}

export function QueueList({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <ul className={cn("max-h-40 scroll-fade-b overflow-y-auto", className)}>
      {children}
    </ul>
  )
}

export function QueueItem({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      className={cn(
        "group/qi flex min-h-8 items-center gap-2 rounded-lg px-1.5 py-1 text-sm transition-colors hover:bg-foreground/5",
        className,
      )}
      {...props}
    />
  )
}

export function QueueItemIndicator({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-block size-2.5 shrink-0 rounded-full border border-muted-foreground/50",
        className,
      )}
    />
  )
}

export function QueueItemContent({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      className={cn("line-clamp-1 min-w-0 grow wrap-break-word", className)}
      {...props}
    />
  )
}

export function QueueItemFile({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex shrink-0 items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 text-xs text-muted-foreground">
      <PaperclipIcon className="size-3" />
      <span className="max-w-24 truncate">{children}</span>
    </span>
  )
}

export function QueueItemActions({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("flex shrink-0 items-center gap-1", className)}
      {...props}
    />
  )
}

export function QueueItemAction({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className={cn("text-muted-foreground hover:text-foreground", className)}
      {...props}
    />
  )
}
