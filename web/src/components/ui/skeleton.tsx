import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

import type React from "react"

const skeletonVariants = cva("animate-pulse motion-reduce:animate-none", {
  variants: {
    shape: {
      default: "rounded-md",
      // The 16px mark of a repository.
      mark: "rounded-[4px]",
      // The place chip of a thin row.
      chip: "rounded-[2px]",
    },
    tone: {
      default: "bg-muted",
      // On a sidebar row, whose hover color hides bg-muted.
      row: "bg-sidebar-foreground/10",
    },
  },
  defaultVariants: { tone: "default", shape: "default" },
})

export function Skeleton({
  className,
  tone,
  shape,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof skeletonVariants>): React.ReactElement {
  return (
    <div
      className={cn(skeletonVariants({ tone, shape }), className)}
      data-slot="skeleton"
      aria-hidden
      {...props}
    />
  )
}
