import { cn } from "@/lib/utils"

import type React from "react"

export function Skeleton({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn(
        "animate-pulse rounded-md bg-muted motion-reduce:animate-none",
        className,
      )}
      data-slot="skeleton"
      aria-hidden
      {...props}
    />
  )
}
