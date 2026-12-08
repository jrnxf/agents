import { FileDiffIcon, FileMinus2Icon, FilePlus2Icon } from "lucide-react"

import { cn } from "@/lib/utils"

import type { FileChange } from "@platform/http/api-types"

/** "+12 −3": the lines that a change added and removed. */
export function Counts({
  added,
  removed,
  className,
}: {
  added: number
  removed: number
  className?: string
}) {
  return (
    <span className={cn("inline-flex gap-1 font-mono num", className)}>
      <span className="text-pass">+{added}</span>
      <span
        className={
          removed > 0 ? "text-destructive" : "text-muted-foreground/70"
        }
      >
        −{removed}
      </span>
    </span>
  )
}

/** A path with its folder in grey and its name in full colour. */
export function PathText({
  path,
  className,
}: {
  path: string
  className?: string
}) {
  const cut = path.lastIndexOf("/") + 1
  return (
    <span className={cn("min-w-0 truncate font-mono", className)} title={path}>
      <span className="text-muted-foreground">{path.slice(0, cut)}</span>
      <span className="text-foreground">{path.slice(cut)}</span>
    </span>
  )
}

export function FileIcon({
  status,
  className,
}: {
  status: FileChange["status"]
  className?: string
}) {
  if (status === "added") {
    return <FilePlus2Icon aria-hidden className={cn("text-pass", className)} />
  }
  if (status === "deleted") {
    return (
      <FileMinus2Icon
        aria-hidden
        className={cn("text-destructive", className)}
      />
    )
  }
  return (
    <FileDiffIcon
      aria-hidden
      className={cn("text-muted-foreground", className)}
    />
  )
}
