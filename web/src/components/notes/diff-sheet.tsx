// The short sheet of a diff pick on a phone (notes issue 09). A tap on a
// row picks it, and this sheet opens at the bottom with 48px buttons: move
// the pick a line up or down, add the next line to it, or add a note. The
// keyboard opens only after "Add a note". The sheet has no backdrop, so the
// rows above it stay in view and take a tap.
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

export type DiffSheetProps = {
  /** "Line 2" or "Lines 2-3". */
  name: string
  /** The path of the file. */
  file: string
  /** The first picked line. */
  quote: string
  /** True after "Add a note": the sheet shows the field. */
  composing: boolean
  /** The pick can move one line up, one line down, or take the next line. */
  can: { up: boolean; down: boolean; next: boolean }
  onUp: () => void
  onDown: () => void
  onNext: () => void
  onCompose: (composing: boolean) => void
  /** Drops the pick: the ✕, or a swipe down. */
  onClear: () => void
  onAdd: (text: string) => void
  /** The popup, so a press in it does not count as a press outside. */
  sheetRef: React.Ref<HTMLDivElement>
}

export function DiffSheet(props: DiffSheetProps) {
  const [text, setText] = React.useState("")
  return (
    <Drawer
      open
      modal={false}
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) props.onClear()
      }}
    >
      <DrawerContent
        ref={props.sheetRef}
        backdrop={false}
        {...{ [NOTE_UI]: "" }}
        data-slot="diff-sheet"
        // The sheet is a part of the page, not a dialog that takes it over.
        initialFocus={false}
      >
        <DrawerBody>
          <div className="flex min-w-0 items-center gap-2">
            <DrawerTitle className="mt-0 whitespace-nowrap">
              {props.name}
            </DrawerTitle>
            <DrawerDescription className="min-w-0">
              <span className="block truncate font-mono meta-size">
                {props.file}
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
          {props.quote !== "" && (
            <p className="truncate border-l-2 border-note-line pl-2 font-mono text-xs text-muted-foreground">
              {props.quote}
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
                disabled={!props.can.up}
                onClick={props.onUp}
              >
                <ArrowUpIcon className="size-[18px]" />
                Line above
              </Button>
              <Button
                type="button"
                variant="outline"
                size="touch"
                disabled={!props.can.down}
                onClick={props.onDown}
              >
                <ArrowDownIcon className="size-[18px]" />
                Line below
              </Button>
              <Button
                type="button"
                variant="outline"
                size="touch"
                disabled={!props.can.next}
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
    </Drawer>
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
