import * as React from "react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

/** A row of chips with a next message to send. It scrolls sideways. */
export function Suggestions({
  className,
  children,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className="w-full scroll-fade-x [scrollbar-width:none] overflow-x-auto"
      {...props}
    >
      <div
        className={cn("flex w-max flex-nowrap items-center gap-2", className)}
      >
        {children}
      </div>
    </div>
  )
}

export function Suggestion({
  suggestion,
  onClick,
  className,
  variant = "outline",
  size = "sm",
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "onClick"> & {
  suggestion: string
  onClick?: (suggestion: string) => void
}) {
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      className={cn("rounded-full px-3.5 font-normal", className)}
      onClick={() => onClick?.(suggestion)}
      {...props}
    >
      {children ?? suggestion}
    </Button>
  )
}
