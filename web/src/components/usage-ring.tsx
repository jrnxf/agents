import { Link } from "@tanstack/react-router"
import { ChartNoAxesColumnIcon } from "lucide-react"
import * as React from "react"

import { useUsage } from "@/api/queries"
import { ringOf } from "@/api/usage-view"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

const circumference = 2 * Math.PI * 5

/** A 14 px ring. `percent` fills it up to 100. */
export function UsageRing({
  percent,
  className,
}: {
  percent: number | null
  className?: string
}) {
  const filled = Math.min(100, Math.max(0, percent ?? 0)) / 100
  return (
    <svg
      aria-hidden
      viewBox="0 0 14 14"
      className={cn(
        "size-3.5 shrink-0 -rotate-90 fill-none stroke-[2.5]",
        className,
      )}
    >
      <circle cx="7" cy="7" r="5" className="stroke-foreground/12" />
      {filled > 0 && (
        <circle
          cx="7"
          cy="7"
          r="5"
          strokeLinecap="round"
          strokeDasharray={`${filled * circumference} ${circumference}`}
          className="stroke-foreground/75"
        />
      )}
    </svg>
  )
}

/**
 * The Usage row of the sidebar. The ring sits at the right end with one
 * percent. The row keeps its height while the data loads.
 */
export function UsageNavLink({
  className,
  active,
}: {
  className: string
  active: boolean
}) {
  const { data: usage, isError } = useUsage()
  const ring = usage === undefined ? null : ringOf(usage)
  const link = (
    <Link
      to="/usage"
      data-nav="usage"
      data-active={active}
      className={className}
    />
  )
  const content = (
    <>
      <ChartNoAxesColumnIcon className="size-4 text-muted-foreground" />
      Usage
      <span
        data-slot="usage-ring"
        className="ml-auto flex h-5 items-center gap-1.5 text-[0.6875rem] text-muted-foreground num"
      >
        {ring === null ? (
          isError ? (
            // The read failed and no data came before it: a plain row.
            <b className="min-w-6 text-right text-xs font-medium text-foreground">
              -
            </b>
          ) : (
            <>
              <Skeleton className="size-3.5 rounded-full" />
              <Skeleton className="h-3 w-6" />
            </>
          )
        ) : (
          <>
            <UsageRing percent={ring.percent} />
            <b className="min-w-6 text-right text-xs font-medium text-foreground">
              {ring.percent === null ? "-" : `${ring.percent}%`}
            </b>
          </>
        )}
      </span>
    </>
  )
  return React.cloneElement(link, undefined, content)
}
