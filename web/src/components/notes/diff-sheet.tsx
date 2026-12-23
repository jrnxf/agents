// The short sheet of a diff pick on a phone (notes issue 09). A tap on a
// row picks it, and this sheet opens at the bottom with 48px buttons: move
// the pick a line up or down, add the next line to it, or add a note. The
// keyboard opens only after "Add a note". The sheet has no backdrop, so the
// rows above it stay in view and take a tap.
import { Drawer as DrawerPrimitive } from "@base-ui/react/drawer"
import { NOTE_LIMITS } from "@jrnxf/agents/chat/protocol"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ListPlusIcon,
  MessageSquarePlusIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"

import { NOTE_UI } from "./text-anchor"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Textarea } from "@/components/ui/textarea"

/** What the sheet shows of a pick. */
export type SheetPick = {
  /** The file and the rows of the pick. */
  id: string
  /** "Line 2" or "Lines 2-3". */
  name: string
  /** The path of the file. */
  file: string
  /** The first picked line. */
  quote: string
  /** The pick can move one line up, one line down, or take the next line. */
  can: { up: boolean; down: boolean; next: boolean }
}

export type DiffSheetProps = {
  /** False with no pick and during a drag: the sheet slides out. */
  open: boolean
  /** The pick, or null after a drop. */
  pick: SheetPick | null
  /** True after "Add a note": the sheet shows the field. */
  composing: boolean
  onUp: () => void
  onDown: () => void
  onNext: () => void
  onCompose: (composing: boolean) => void
  /** Drops the pick: the ✕, or a swipe down or Escape at the buttons. */
  onClear: () => void
  onAdd: (text: string) => void
  /** The popup, so a press in it does not count as a press outside. */
  sheetRef: React.Ref<HTMLDivElement>
}

export function DiffSheet(props: DiffSheetProps) {
  // The sheet shows the last pick while it slides out.
  const [shown, setShown] = React.useState(props.pick)
  const [text, setText] = React.useState("")
  if (props.pick !== null && props.pick !== shown) {
    // A draft belongs to its lines: a new pick starts with an empty field.
    if (props.pick.id !== shown?.id) setText("")
    setShown(props.pick)
  }
  // A drop of the pick drops its draft too.
  if (props.pick === null && text !== "") setText("")
  return (
    <Drawer
      open={props.open}
      modal={false}
      disablePointerDismissal
      onOpenChange={(open) => {
        if (open) return
        // In the field, Escape or a swipe steps back to the buttons and
        // keeps the text, as the Escape of the gutter does.
        if (props.composing) props.onCompose(false)
        else props.onClear()
      }}
    >
      {/* It keeps the field above a software keyboard. */}
      <DrawerPrimitive.VirtualKeyboardProvider>
        {shown !== null && (
          <DiffSheetContent
            {...props}
            pick={shown}
            text={text}
            setText={setText}
          />
        )}
      </DrawerPrimitive.VirtualKeyboardProvider>
    </Drawer>
  )
}

function DiffSheetContent({
  pick,
  text,
  setText,
  ...props
}: Omit<DiffSheetProps, "pick"> & {
  pick: SheetPick
  text: string
  setText: (text: string) => void
}) {
  return (
    <DrawerContent
      ref={props.sheetRef}
      backdrop={false}
      {...{ [NOTE_UI]: "" }}
      data-slot="diff-sheet"
      // The sheet is a part of the page, not a dialog that takes it over.
      initialFocus={false}
    >
      {/* While the sheet slides out, its buttons take no tap. */}
      <DrawerBody inert={!props.open}>
        <div className="flex min-w-0 items-center gap-2">
          <DrawerTitle className="mt-0 whitespace-nowrap">
            {pick.name}
          </DrawerTitle>
          <DrawerDescription className="min-w-0">
            <span className="block truncate font-mono meta-size">
              {pick.file}
            </span>
          </DrawerDescription>
          {!props.composing && (
            <Button
              type="button"
              variant="ghost"
              size="touch"
              aria-label="Drop the pick"
              onClick={props.onClear}
              className="-mr-2.5 ml-auto"
            >
              <XIcon className="size-[18px]" />
            </Button>
          )}
        </div>
        {pick.quote !== "" && (
          <p className="truncate border-l-2 border-note-line pl-2 font-mono text-xs text-muted-foreground">
            {pick.quote}
          </p>
        )}
        {props.composing ? (
          <form
            className="flex flex-col gap-2.5"
            onSubmit={(event) => {
              event.preventDefault()
              // The sheet is portaled, but in the React tree it sits in the
              // thread: a submit that bubbles to the composer sends it.
              event.stopPropagation()
              props.onAdd(text)
            }}
          >
            <Textarea
              autoFocus
              value={text}
              onChange={(event) => setText(event.target.value)}
              maxLength={NOTE_LIMITS.comment}
              rows={3}
              placeholder="Add a comment"
              aria-label="Comment"
              className="max-h-40 min-h-19 resize-none"
            />
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="outline"
                size="touch"
                onClick={() => props.onCompose(false)}
              >
                Cancel
              </Button>
              <Button type="submit" size="touch">
                Add note
              </Button>
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              size="touch"
              disabled={!pick.can.up}
              onClick={props.onUp}
            >
              <ArrowUpIcon className="size-[18px]" />
              Line above
            </Button>
            <Button
              type="button"
              variant="outline"
              size="touch"
              disabled={!pick.can.down}
              onClick={props.onDown}
            >
              <ArrowDownIcon className="size-[18px]" />
              Line below
            </Button>
            <Button
              type="button"
              variant="outline"
              size="touch"
              disabled={!pick.can.next}
              onClick={props.onNext}
            >
              <ListPlusIcon className="size-[18px]" />
              Add next line
            </Button>
            <Button
              type="button"
              size="touch"
              onClick={() => props.onCompose(true)}
            >
              <MessageSquarePlusIcon className="size-[18px]" />
              Add a note
            </Button>
          </div>
        )}
      </DrawerBody>
    </DrawerContent>
  )
}

/**
 * Scrolls the rows so the picked rows stay above the sheet. It reads the
 * height of the sheet, not its box, as the sheet may still slide in.
 */
export function keepAboveSheet(
  top: HTMLElement,
  bottom: HTMLElement,
  sheet: HTMLElement,
) {
  const scroller = scrollParent(bottom)
  if (scroller === null) return
  const edge = window.innerHeight - sheet.offsetHeight
  const low = bottom.getBoundingClientRect().bottom
  if (low > edge - 24) {
    scroller.scrollTop += low - (edge - 48)
    return
  }
  const high = top.getBoundingClientRect().top
  const start = scroller.getBoundingClientRect().top
  if (high < start + 8) scroller.scrollTop -= start + 48 - high
}

/**
 * Gives the last rows room to rise above the sheet: the box that scrolls the
 * rows gets a bottom padding of the height of the sheet and the gap that
 * keepAboveSheet keeps, also when the sheet grows. It returns the release:
 * as the sheet slides out, the rows stay where they are, and the room
 * shrinks only as they scroll up.
 */
export function roomForSheet(row: HTMLElement, sheet: HTMLElement) {
  const room = () => `${sheet.offsetHeight + 48}px`
  for (let at = row.parentElement; at !== null; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at)
    if (overflowY !== "auto" && overflowY !== "scroll") continue
    // The room of the last sheet may still be there: its padding is not the
    // padding of the box.
    const before = at.dataset.sheetRoom ?? at.style.paddingBottom
    at.style.paddingBottom = room()
    // A box that grows with the rows, as a box that scrolls them sideways
    // does, does not scroll them up: the box that does is further out.
    if (at.scrollHeight <= at.clientHeight) {
      at.style.paddingBottom = before
      continue
    }
    const scroller = at
    scroller.dataset.sheetRoom = before
    const observer = new ResizeObserver(() => {
      scroller.style.paddingBottom = room()
    })
    observer.observe(sheet)
    return () => {
      observer.disconnect()
      let held = scroller.style.paddingBottom
      const end = () => {
        scroller.removeEventListener("scroll", onScroll)
        delete scroller.dataset.sheetRoom
      }
      // The room keeps only the part below the rows in view.
      const shrink = () => {
        const top = scroller.scrollTop
        scroller.style.paddingBottom = before
        const over = top + scroller.clientHeight - scroller.scrollHeight
        if (over < 1) {
          end()
          return
        }
        const own = Number.parseFloat(getComputedStyle(scroller).paddingBottom)
        held = `${(own || 0) + over}px`
        scroller.style.paddingBottom = held
        scroller.scrollTop = top
      }
      function onScroll() {
        // A new sheet took the room, and it shrinks it in its turn.
        if (scroller.style.paddingBottom === held) shrink()
        else scroller.removeEventListener("scroll", onScroll)
      }
      scroller.addEventListener("scroll", onScroll, { passive: true })
      shrink()
    }
  }
  return () => {}
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at)
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      at.scrollHeight > at.clientHeight
    ) {
      return at
    }
  }
  return null
}
