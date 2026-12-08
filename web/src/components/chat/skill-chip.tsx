import { SparklesIcon } from "lucide-react"
import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * A skill call as a chip (interactive session spec 5.4): in the composer
 * before the send, and in the sent message. `children` goes after the name,
 * as the remove button of the composer.
 */
export function SkillChip({
  name,
  className,
  children,
  ...props
}: React.ComponentProps<"span"> & { name: string }) {
  return (
    <span
      data-slot="skill-chip"
      {...props}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-lg bg-muted px-2 font-mono text-xs font-normal text-foreground",
        className,
      )}
    >
      <SparklesIcon className="size-3 text-muted-foreground" />
      {name}
      {children}
    </span>
  )
}
