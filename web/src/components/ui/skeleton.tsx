import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

import type React from "react"

const skeletonVariants = cva(
  "animate-pulse rounded-md motion-reduce:animate-none",
  {
    variants: {
      tone: {
        default: "bg-muted",
        // On a sidebar row, whose hover color hides bg-muted.
        row: "bg-sidebar-foreground/10",
      },
    },
    defaultVariants: { tone: "default" },
  },
)

export function Skeleton({
  className,
  tone,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof skeletonVariants>): React.ReactElement {
  return (
    <div
      className={cn(skeletonVariants({ tone }), className)}
      data-slot="skeleton"
      aria-hidden
      {...props}
    />
  )
}
