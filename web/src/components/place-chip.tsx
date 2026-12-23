// The place chip of a thread row: "Mac", "Host", or the name of the other
// Mac that the hub copies the thread from (`owner.name`, hub copy spec
// 5.13). A hub of today gives no name, so the chip says "Remote". The thin
// sidebar, the phone list and the Archived view show the same chip.
import { type ListThread } from "@jrnxf/agents/chat/client"
import { LaptopIcon, ServerIcon } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * The name of the other Mac, on one line, or null when the hub gave none.
 * The name is text from another machine, so a blank one counts as none.
 */
function remoteName(thread: ListThread): string | null {
  if (thread.place !== "remote") return null
  const name = thread.summary.owner?.name?.replace(/\s+/g, " ").trim() ?? ""
  return name === "" ? null : name
}

export function PlaceChip({ thread }: { thread: ListThread }) {
  const PlaceIcon = thread.place === "mac" ? LaptopIcon : ServerIcon
  const name = remoteName(thread)
  const place =
    thread.place === "mac" ? "Mac" : thread.place === "host" ? "Host" : "Remote"
  return (
    <span
      data-slot="row-place"
      title={name ?? undefined}
      className={cn(
        "inline-flex h-4 items-center gap-0.75 rounded-xs bg-fg7 pr-1.25 pl-1 chip-size font-medium",
        // A long name shrinks first, to an ellipsis. The fixed words keep
        // their width.
        name === null ? "shrink-0" : "max-w-28 min-w-0",
      )}
    >
      <PlaceIcon aria-hidden className="size-[11px] shrink-0" />
      {name === null ? (
        place
      ) : (
        // `dir="auto"` isolates the name, so a direction mark in it cannot
        // turn the text around it.
        <span dir="auto" className="truncate">
          {name}
        </span>
      )}
    </span>
  )
}
