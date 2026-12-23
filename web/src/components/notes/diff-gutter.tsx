// The rows of a diff, with a gutter that takes diff notes (notes spec 5.4
// and 5.6, issue 05). Each line shows its number in the old and in the new
// file. A press on a line number or on the + of a line picks the line, and
// a drag picks a range: the lines light up, and the note popover opens on
// release, as on GitHub. Shift with a click or an arrow key extends the
// range. Escape closes the popover, then drops the range. The same rows
// show unified or split, and both give the anchor of the same `DiffLine`
// rows, so a note is the same in either view.
import { addDraftNote } from "@jrnxf/agents/chat/client"
import { knownAnchor } from "@jrnxf/agents/chat/protocol"
import { PlusIcon } from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"

import {
  diffAnchorOf,
  isCodeLine,
  rowsOfAnchor,
  type CodeLine,
  type DiffPlace,
} from "./diff-anchor"
import { NotePopover } from "./note-popover"
import { useDraftNotes } from "./note-tray"
import { appDrafts } from "@/api/thread-drafts"
import { useThreadActions } from "@/components/thread/thread-actions"
import { useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

import type { DiffLine } from "@jrnxf/agents/chat/client"

import type { DiffLayout } from "./diff-layout"

/** A unified row, or the left (old) or right (new) cell of a split row. */
type Side = "u" | "l" | "r"

/** The picked rows: `a` where the press started, `b` where it is now. */
type Pick = { a: number; b: number }

export type DiffRowsProps = {
  lines: readonly DiffLine[]
  layout: DiffLayout
  /** Where the diff comes from. With none, the rows take no notes. */
  place: DiffPlace | null
  /**
   * After a note is added. With `send`, the message goes too. With no
   * handler, the composer sends with `send` and takes the focus.
   */
  afterAdd?: (send: boolean) => void
}

/** The rows of a diff. They take notes on a thread page with a place. */
export function DiffRows(props: DiffRowsProps) {
  const threadId = useThreadActions()?.threadId
  if (props.place === null || threadId === undefined) {
    return <RowsView lines={props.lines} layout={props.layout} gutter={null} />
  }
  return <NotedRows {...props} place={props.place} threadId={threadId} />
}

// The parts of the rows that the gutter of a thread page drives.
type Gutter = {
  pick: Pick | null
  marked: ReadonlySet<number>
  dragging: boolean
  phone: boolean
  cellRef: (key: string) => (element: HTMLElement | null) => void
  onPointerDown: (
    event: React.PointerEvent<HTMLButtonElement>,
    index: number,
    side: Side,
    plus: boolean,
  ) => void
  onPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => void
  onPointerEnd: (event: React.PointerEvent<HTMLButtonElement>) => void
  onClick: (
    event: React.MouseEvent<HTMLButtonElement>,
    index: number,
    plus: boolean,
  ) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void
}

function within(pick: Pick | null, index: number): boolean {
  return (
    pick !== null &&
    index >= Math.min(pick.a, pick.b) &&
    index <= Math.max(pick.a, pick.b)
  )
}

/** The number that names a line: its number in the new file, else the old. */
function lineNumber(line: CodeLine): number | null {
  if (line.kind === "removed") return line.oldLine
  if (line.kind === "added") return line.line
  return line.line ?? line.oldLine
}

/** "Line 2", "Line 2, removed", "Line 2, old and new" or "Lines 2-3". */
function rangeName(lines: readonly DiffLine[], lo: number, hi: number): string {
  const top = lines[lo]
  const bottom = lines[hi]
  if (!isCodeLine(top) || !isCodeLine(bottom)) return "Lines"
  const a = lineNumber(top)
  const b = lineNumber(bottom)
  if (lo === hi)
    return `Line ${a ?? ""}${top.kind === "removed" ? ", removed" : ""}`
  if (a === b) return `Line ${a ?? ""}, old and new`
  return `Lines ${a ?? ""}-${b ?? ""}`
}

/** The next line of a file from `from`, one step in `step`, or `from`. */
function nextCodeLine(
  lines: readonly DiffLine[],
  from: number,
  step: 1 | -1,
): number {
  for (
    let index = from + step;
    index >= 0 && index < lines.length;
    index += step
  ) {
    if (isCodeLine(lines[index])) return index
  }
  return from
}

function NotedRows({
  lines,
  layout,
  place,
  afterAdd,
  threadId,
}: DiffRowsProps & { place: DiffPlace; threadId: string }) {
  const actions = useThreadActions()
  const phone = useIsPhone()
  const [pick, setPick] = React.useState<Pick | null>(null)
  // The pointer handlers read the pick of this event, not of the last render.
  const pickRef = React.useRef<Pick | null>(null)
  const choose = React.useCallback((next: Pick | null) => {
    pickRef.current = next
    setPick(next)
  }, [])
  const [open, setOpen] = React.useState(false)
  const [dragging, setDragging] = React.useState(false)
  const drag = React.useRef<{
    plus: boolean
    side: Side
    /** A press on the + of a picked range keeps the range until it moves. */
    keep: Pick | null
  } | null>(null)
  // Each cell by `<side>:<index>`, and the first cell of each row by
  // `lead:<index>`: the pointer finds the row under it, and the popover
  // opens at the start of the row.
  const cells = React.useRef(new Map<string, HTMLElement>())
  const cellRef = React.useCallback(
    (key: string) => (element: HTMLElement | null) => {
      if (element === null) cells.current.delete(key)
      else cells.current.set(key, element)
    },
    [],
  )

  // A new layout draws new cells: a picked range stays, but the popover
  // closes, as its row is gone.
  const [drawn, setDrawn] = React.useState(layout)
  if (drawn !== layout) {
    setDrawn(layout)
    setOpen(false)
  }

  const notes = useDraftNotes(threadId)
  const marked = React.useMemo(() => {
    const rows = new Set<number>()
    for (const note of notes) {
      const on = knownAnchor(note.on)
      if (on?.kind !== "diff") continue
      if (on.file !== place.file && on.file !== place.oldFile) continue
      if (!sameSource(on.source, place.source)) continue
      const range = rowsOfAnchor(lines, on)
      if (range === null) continue
      for (let index = range[0]; index <= range[1]; index++) rows.add(index)
    }
    return rows
  }, [notes, lines, place])

  // The column under the pointer: a drag in a split view crosses from the
  // old file to the new one, as a range from a removed to an added line.
  function sideAtX(x: number, side: Side): Side {
    if (side === "u") return "u"
    for (const [key, element] of cells.current) {
      if (key.startsWith("r:")) {
        return x >= element.getBoundingClientRect().left ? "r" : "l"
      }
    }
    return side
  }

  function cellAtY(y: number, side: Side): number | null {
    const pool = [...cells.current]
      .flatMap(([key, element]) => {
        const [at, index] = key.split(":")
        return at === side ? [{ index: Number(index), element }] : []
      })
      .toSorted((one, two) => one.index - two.index)
    for (const cell of pool) {
      if (y < cell.element.getBoundingClientRect().bottom) return cell.index
    }
    return pool.at(-1)?.index ?? null
  }

  const gutter: Gutter = {
    pick,
    marked,
    dragging,
    phone,
    cellRef,
    onPointerDown(event, index, side, plus) {
      if (event.button !== 0) return
      // No text selection and no focus move: the press picks lines.
      event.preventDefault()
      const now = pickRef.current
      if (event.shiftKey && now !== null) {
        choose({ a: now.a, b: index })
        if (plus || open) setOpen(true)
        return
      }
      const keep = plus && within(now, index) ? now : null
      drag.current = { plus, side, keep }
      if (keep === null) {
        choose({ a: index, b: index })
        setOpen(false)
      }
      setDragging(true)
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove(event) {
      const now = drag.current
      if (now === null) return
      const index = cellAtY(event.clientY, sideAtX(event.clientX, now.side))
      if (index === null) return
      if (now.keep !== null) {
        const end = Math.max(now.keep.a, now.keep.b)
        if (index === now.keep.b || index === end) return
        choose({ a: end, b: index })
        setOpen(false)
        now.keep = null
        return
      }
      const current = pickRef.current
      if (current === null || current.b === index) return
      choose({ a: current.a, b: index })
    },
    onPointerEnd(event) {
      const now = drag.current
      if (now === null) return
      drag.current = null
      setDragging(false)
      const current = pickRef.current
      if (
        event.type === "pointerup" &&
        current !== null &&
        (now.plus || current.a !== current.b)
      ) {
        setOpen(true)
      }
    },
    onClick(event, index, plus) {
      // A pointer press did its work in pointerdown. This is Enter or Space.
      if (event.detail !== 0) return
      const now = pickRef.current
      if (event.shiftKey && now !== null) choose({ a: now.a, b: index })
      else if (!(plus && within(now, index))) choose({ a: index, b: index })
      if (plus) setOpen(true)
    },
    onKeyDown(event) {
      const now = pickRef.current
      if (event.key === "Escape" && now !== null) {
        // The range goes before the dialog around it closes.
        event.stopPropagation()
        if (open) setOpen(false)
        else choose(null)
        return
      }
      if (!event.shiftKey) return
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
      event.preventDefault()
      const index = Number(event.currentTarget.dataset.index)
      const from = now ?? { a: index, b: index }
      choose({
        a: from.a,
        b: nextCodeLine(lines, from.b, event.key === "ArrowDown" ? 1 : -1),
      })
    },
  }

  const lo = pick === null ? -1 : Math.min(pick.a, pick.b)
  const hi = pick === null ? -1 : Math.max(pick.a, pick.b)
  const anchor = React.useMemo(
    () => (pick === null ? null : diffAnchorOf(lines, pick.a, pick.b, place)),
    [pick, lines, place],
  )
  // The popover opens under the last picked row, 4px in from the block.
  // The anchor reads the cell when the popover places itself, after the
  // cells of the pick exist.
  const popoverAnchor = React.useCallback(() => {
    const element = cells.current.get(`lead:${hi}`)
    if (element === undefined) return null
    return {
      contextElement: element,
      getBoundingClientRect: () => {
        const box = element.getBoundingClientRect()
        return new DOMRect(box.x + 3, box.y, box.width - 3, box.height - 2)
      },
    }
  }, [hi])

  function add(text: string, send: boolean) {
    if (anchor === null) return
    // The tray and the composer read the store: flushSync renders them with
    // the note before the form sends, so the note goes with the message.
    flushSync(() => addDraftNote(appDrafts, threadId, { text, on: anchor }))
    choose(null)
    setOpen(false)
    if (afterAdd !== undefined) {
      afterAdd(send)
      return
    }
    const field = actions?.field.current
    if (send) field?.closest("form")?.requestSubmit()
    field?.focus()
  }

  return (
    <>
      <RowsView lines={lines} layout={layout} gutter={gutter} />
      {open && anchor !== null && hi !== -1 && (
        <NotePopover
          anchor={popoverAnchor}
          header={
            <div className="flex min-w-0 items-baseline gap-2 text-xs">
              <b className="font-semibold whitespace-nowrap">
                {rangeName(lines, lo, hi)}
              </b>
              <span className="min-w-0 truncate font-mono meta-size text-muted-foreground">
                {anchor.file}
              </span>
            </div>
          }
          copy={quoteOf(lines, lo, hi)}
          mode="add"
          onSubmit={add}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function sameSource(
  one: DiffPlace["source"],
  two: DiffPlace["source"],
): boolean {
  if ("seq" in one && "seq" in two) return one.seq === two.seq
  if ("commit" in one && "commit" in two) return one.commit === two.commit
  return false
}

/** The first picked line, with " …" when the range holds more lines. */
function quoteOf(lines: readonly DiffLine[], lo: number, hi: number): string {
  const top = lines[lo]
  const text = isCodeLine(top) ? top.text.trim() : ""
  return hi > lo ? `${text} …` : text
}

const rowBase =
  "relative -mx-2.5 grid min-h-lh gap-x-3 px-2.5 after:absolute after:start-1 after:top-0 after:select-none"

const TONE: Record<CodeLine["kind"], string> = {
  same: "after:text-muted-foreground",
  removed: "bg-destructive/10 after:text-destructive after:content-['−']",
  added: "bg-pass-fill/10 after:text-pass after:content-['+']",
}

const breakClass =
  "my-1.5 border-y border-dashed bg-subtle py-1 font-sans text-muted-foreground"

/** The width of the number columns for the highest number of the diff. */
function numberWidths(lines: readonly DiffLine[]): {
  old: string
  new: string
} {
  let top = 0
  for (const line of lines) {
    if (!isCodeLine(line)) continue
    top = Math.max(top, line.kind === "removed" ? 0 : (line.line ?? 0))
    top = Math.max(top, line.kind === "added" ? 0 : (line.oldLine ?? 0))
  }
  const digits = String(top).length
  // Three digits fit the 24px column of the design. The new column holds
  // the + too.
  if (digits <= 3) return { old: "1.5rem", new: "2.875rem" }
  return { old: `${digits}ch`, new: `calc(${digits}ch + 1.375rem)` }
}

/** The text of a line that has no number: a gap, a cut or a remark. */
function breakText(line: DiffLine): React.ReactNode {
  switch (line.kind) {
    case "gap":
      return (
        <>
          <span aria-hidden>⋯</span>
          <span className="sr-only">Lines with no change</span>
        </>
      )
    case "cut":
      return "The middle of the diff is cut here."
    case "note":
      return line.text
    default:
      return null
  }
}

function RowsView({
  lines,
  layout,
  gutter,
}: {
  lines: readonly DiffLine[]
  layout: DiffLayout
  gutter: Gutter | null
}) {
  const widths = React.useMemo(() => numberWidths(lines), [lines])
  const lo = gutter?.pick ? Math.min(gutter.pick.a, gutter.pick.b) : -1
  const hi = gutter?.pick ? Math.max(gutter.pick.a, gutter.pick.b) : -1
  // The + of the picked range: at the moving end while a drag goes, else
  // on the last line.
  const plusAt =
    gutter?.pick == null ? -1 : gutter.dragging ? gutter.pick.b : hi
  const picked = (index: number) => index >= lo && index <= hi

  function numberCell(
    index: number,
    side: Side,
    column: "old" | "new",
    number: number | null,
    plusNumber: number | null,
  ) {
    const on = picked(index)
    return (
      <span
        data-slot="code-block-line-number"
        style={{ "--number-w": widths[column] } as React.CSSProperties}
        className={cn(
          "relative flex w-(--number-w) items-center justify-end",
          column === "new" && "pr-5.5",
        )}
      >
        {number !== null &&
          (gutter === null ? (
            <span className="text-muted-foreground tabular-nums select-none">
              {number}
            </span>
          ) : (
            <button
              type="button"
              data-index={index}
              aria-label={`${column === "old" ? "Old" : "New"} line ${number}`}
              aria-pressed={on}
              onPointerDown={(event) =>
                gutter.onPointerDown(event, index, side, false)
              }
              onPointerMove={gutter.onPointerMove}
              onPointerUp={gutter.onPointerEnd}
              onPointerCancel={gutter.onPointerEnd}
              onClick={(event) => gutter.onClick(event, index, false)}
              onKeyDown={gutter.onKeyDown}
              className={cn(
                "cursor-pointer touch-none rounded-sm text-end tabular-nums outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/50",
                on
                  ? "font-medium text-note-foreground"
                  : "text-muted-foreground hover:text-foreground",
                gutter.phone && "-my-1 py-1",
                gutter.dragging && "cursor-row-resize",
              )}
            >
              {number}
            </button>
          ))}
        {gutter !== null && plusNumber !== null && (
          <button
            type="button"
            data-index={index}
            aria-label={`Add a note on line ${plusNumber}. Drag to select more lines`}
            onPointerDown={(event) =>
              gutter.onPointerDown(event, index, side, true)
            }
            onPointerMove={gutter.onPointerMove}
            onPointerUp={gutter.onPointerEnd}
            onPointerCancel={gutter.onPointerEnd}
            onClick={(event) => gutter.onClick(event, index, true)}
            onKeyDown={gutter.onKeyDown}
            className={cn(
              "absolute top-1/2 right-0 z-10 flex size-4.5 -translate-y-1/2 cursor-pointer touch-none items-center justify-center rounded-sm bg-primary text-primary-foreground shadow-sm ring-1 ring-background outline-none hover:scale-110 focus-visible:ring-3 focus-visible:ring-ring/50",
              index === plusAt
                ? "pointer-events-auto opacity-100"
                : "pointer-events-none opacity-0",
              // The + shows on the row under the pointer, but not while a
              // drag goes. A hover on the old cell of a split row shows the
              // + of its new cell.
              index !== plusAt &&
                !gutter.dragging &&
                "group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 [[data-side=l]:hover+[data-side=r]_&]:pointer-events-auto [[data-side=l]:hover+[data-side=r]_&]:opacity-100",
              gutter.dragging && "cursor-row-resize",
            )}
          >
            <PlusIcon aria-hidden className="size-3" />
          </button>
        )}
      </span>
    )
  }

  const textClass =
    "min-w-0 in-data-wrap:whitespace-pre-wrap in-data-wrap:wrap-anywhere"

  if (layout === "unified") {
    return lines.map((line, index) => {
      if (!isCodeLine(line)) {
        return (
          <span
            key={index}
            ref={gutter?.cellRef(`lead:${index}`)}
            className={cn(rowBase, "grid-cols-[auto_auto_1fr]", breakClass)}
          >
            <span
              style={{ "--number-w": widths.old } as React.CSSProperties}
              className="w-(--number-w)"
            />
            <span
              style={{ "--number-w": widths.new } as React.CSSProperties}
              className="w-(--number-w)"
            />
            <span className="min-w-0">{breakText(line)}</span>
          </span>
        )
      }
      const on = picked(index)
      const ref = gutter?.cellRef
      return (
        <span
          key={index}
          ref={
            ref === undefined
              ? undefined
              : (element) => {
                  ref(`u:${index}`)(element)
                  ref(`lead:${index}`)(element)
                }
          }
          data-slot="code-block-line"
          data-variant={line.kind}
          data-side="u"
          className={cn(
            "group/row",
            rowBase,
            "grid-cols-[auto_auto_1fr]",
            TONE[line.kind],
            gutter?.marked.has(index) && "bg-note!",
            on &&
              "bg-note! before:absolute before:inset-y-0 before:start-0 before:w-0.5 before:bg-note-line",
            gutter?.dragging && "select-none",
          )}
        >
          {numberCell(
            index,
            "u",
            "old",
            line.kind === "added" ? null : line.oldLine,
            null,
          )}
          {numberCell(
            index,
            "u",
            "new",
            line.kind === "removed" ? null : line.line,
            lineNumber(line),
          )}
          <span
            data-slot="code-block-line-content"
            className={cn(textClass, "whitespace-pre")}
          >
            {line.text}
          </span>
        </span>
      )
    })
  }

  // Split: a run of removed lines and the run of added lines after it pair
  // row by row, as GitHub pairs them. The longer run has empty cells.
  type Row = { left: number; right: number } | { other: number }
  const rows: Row[] = []
  for (let index = 0; index < lines.length;) {
    const line = lines[index]
    if (!isCodeLine(line)) {
      rows.push({ other: index })
      index++
      continue
    }
    if (line.kind === "same") {
      rows.push({ left: index, right: index })
      index++
      continue
    }
    const removed: number[] = []
    while (lines[index]?.kind === "removed") removed.push(index++)
    const added: number[] = []
    while (lines[index]?.kind === "added") added.push(index++)
    for (let at = 0; at < Math.max(removed.length, added.length); at++) {
      rows.push({ left: removed[at] ?? -1, right: added[at] ?? -1 })
    }
  }

  function cell(index: number, side: "l" | "r", leadOf: readonly number[]) {
    const ref = gutter?.cellRef
    const leadRef =
      side === "l" && ref !== undefined
        ? (element: HTMLElement | null) => {
            for (const lead of leadOf) ref(`lead:${lead}`)(element)
          }
        : undefined
    const line = lines[index]
    if (!isCodeLine(line)) {
      return (
        <span ref={leadRef} className={cn(rowBase, "grid-cols-[auto_1fr]")} />
      )
    }
    const on = picked(index)
    return (
      <span
        ref={
          ref === undefined
            ? undefined
            : (element) => {
                ref(`${side}:${index}`)(element)
                leadRef?.(element)
              }
        }
        data-side={side}
        className={cn(
          "group/row",
          rowBase,
          "grid-cols-[auto_1fr]",
          line.kind !== "same" && TONE[line.kind],
          (gutter?.marked.has(index) || on) && "bg-note!",
          gutter?.dragging && "select-none",
        )}
      >
        {numberCell(
          index,
          side,
          side === "l" ? "old" : "new",
          side === "l"
            ? line.kind === "added"
              ? null
              : line.oldLine
            : line.kind === "removed"
              ? null
              : line.line,
          side === "r" ? lineNumber(line) : null,
        )}
        <span
          data-slot="code-block-line-content"
          className={cn(textClass, "truncate whitespace-pre")}
        >
          {line.text}
        </span>
      </span>
    )
  }

  return (
    <span className="col-span-full grid w-full min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-5">
      {rows.map((row) => {
        if ("other" in row) {
          return (
            <span
              key={`o${row.other}`}
              ref={gutter?.cellRef(`lead:${row.other}`)}
              className={cn(rowBase, "col-span-full", breakClass)}
            >
              {breakText(lines[row.other] ?? { kind: "gap" })}
            </span>
          )
        }
        const leads = [row.left, row.right].filter((index) => index !== -1)
        return (
          <React.Fragment key={`${row.left}:${row.right}`}>
            {cell(row.left, "l", leads)}
            {cell(row.right, "r", leads)}
          </React.Fragment>
        )
      })}
    </span>
  )
}
