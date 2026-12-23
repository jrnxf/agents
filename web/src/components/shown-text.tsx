// A text with its hidden characters as chips (thread screens, the approval
// card and the thread rows). Each hidden character comes as its own piece
// of the event, so the app draws the chip and model text cannot fake one.
// The approval card, the rows of the list and the phone cards share it, so
// a chip looks the same in each place.
import { textPartSchema, type TextPart } from "@jrnxf/agents/chat/protocol"
import * as React from "react"

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"

/** A code point as the card names it: `U+202E`. */
function codePointName(code: number) {
  return `U+${code.toString(16).toUpperCase().padStart(4, "0")}`
}

// The look of a chip. It is inline with a line height of 1, so its border
// does not change the height of the line, and a ring (not an outline) marks
// its focus with no shift.
const chipClass =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- the chip sits in text of 12 to 13.5px, so it takes a size relative to that text
  "mx-px rounded-sm border border-attn/50 bg-attn-soft px-1 font-mono text-[0.8em] leading-none font-medium text-attn outline-none focus-visible:ring-2 focus-visible:ring-ring/50"

/**
 * A hidden character as a chip: its code point in a bordered pill, drawn by
 * the app and not by the text, so model text cannot make one. VS Code
 * (1.63 and later) does the same in its editor: it highlights each
 * invisible character, with a hover that explains it. The explanation is a
 * Popover that opens on hover, focus and a tap: Base UI turns a Tooltip off
 * on touch, and names the hover Popover for this (an infotip). Inside a
 * button the chip is plain, since a control cannot hold another one: the
 * button takes the focus, and the label names the character.
 */
function HiddenChip({
  code,
  interactive,
}: {
  code: number
  interactive: boolean
}) {
  const name = codePointName(code)
  const label = `Hidden character ${name}`
  if (!interactive) {
    return (
      <span
        data-slot="hidden-char"
        role="img"
        aria-label={label}
        className={chipClass}
      >
        {name}
      </span>
    )
  }
  return (
    <Popover>
      <PopoverTrigger
        data-slot="hidden-char"
        aria-label={label}
        openOnHover
        delay={100}
        closeDelay={150}
        nativeButton={false}
        // The look is the chip's own, on the element that the trigger
        // renders, not a restyle of a shared trigger.
        render={<span className={chipClass} />}
      >
        {name}
      </PopoverTrigger>
      <PopoverContent fit side="top">
        A hidden character, {name}. The text holds it, but it shows nothing or
        changes how the text reads.
      </PopoverContent>
    </Popover>
  )
}

/** A piece that the card can draw: text, or a hidden character. */
function drawable(part: unknown): part is TextPart {
  // The one rule of the protocol, so the card and the schema cannot drift.
  return textPartSchema.safeParse(part).success
}

/**
 * A text of a card or a row: its pieces, with each hidden character as a
 * chip, when the event sends them, or else its text as it is. An older
 * runner sends no pieces, and its text holds each escape as text, such as
 * `⟨U+202E⟩`. A list with a piece that the card cannot draw shows the text
 * too.
 */
export function ShownText({
  text,
  parts,
  interactive = true,
}: {
  text: string
  parts: readonly unknown[] | undefined
  /**
   * False inside a control, or a row that is a link: the chips are plain,
   * and the control takes the focus.
   */
  interactive?: boolean
}) {
  if (!Array.isArray(parts) || !parts.every(drawable)) return text
  return parts.map((part, index) =>
    typeof part === "string" ? (
      // The pieces of one text never move, so their place is their key.
      <React.Fragment key={index}>{part}</React.Fragment>
    ) : (
      <HiddenChip key={index} code={part.hidden} interactive={interactive} />
    ),
  )
}
