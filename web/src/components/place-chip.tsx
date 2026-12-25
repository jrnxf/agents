// The place chip of a thread row: "Mac", "Host", or the name of the other
// Mac that the hub copies the thread from (`owner.name`, hub copy spec
// 5.13). A hub of today gives no name, so the chip says "Remote". The thin
// sidebar, the phone list and the Archived view show the same chip.
import { type ListThread } from "@jrnxf/tiller/chat/client"
import { LaptopIcon, ServerIcon } from "lucide-react"

import { cn } from "@/lib/utils"

// The same classes as the file names of chat/server/name.ts. A control
// character, a line or paragraph separator or a bidi control can make a
// second line or turn `mac.exe` around, so it goes. A tab or a break between
// two words leaves one space: also NEL, FS, GS, RS and US (bidi class B or
// S), which `\s` misses. A character that shows nothing stays (a zero-width
// joiner holds an emoji together), but a name of only such characters counts
// as blank. U+FEFF (a byte order mark) shows nothing, but `\s` holds it, so it
// goes before the spaces collapse and leaves no space.
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu
const SHOWS_NOTHING = /[\s\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\p{Cs}]/gu

/**
 * The name of the other Mac, on one line, or null when the hub gave none.
 * The name is text from another machine, so a blank one counts as none.
 */
export function remoteName(thread: ListThread): string | null {
  if (thread.place !== "remote") return null
  const name = (thread.summary.owner?.name ?? "")
    .replace(/\uFEFF/g, "")
    // oxlint-disable-next-line no-control-regex -- NEL, FS, GS, RS and US are breaks
    .replace(BREAKS, (c) => (/[\s\u0085\u001C-\u001F]/.test(c) ? " " : ""))
    .replace(/\s+/g, " ")
    .trim()
  return name.replace(SHOWS_NOTHING, "") === "" ? null : name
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
        // A name keeps its width up to 80px, then ends in an ellipsis. A
        // chip that shrank with the row would cut a short name and leave a
        // long one wide.
        name === null ? "shrink-0" : "max-w-20 shrink-0",
      )}
    >
      <PlaceIcon aria-hidden className="size-[11px] shrink-0" />
      {name === null ? (
        place
      ) : (
        // `dir="auto"` isolates the name, so a right-to-left name cannot
        // turn the text around it.
        <span dir="auto" className="truncate">
          {name}
        </span>
      )}
    </span>
  )
}
