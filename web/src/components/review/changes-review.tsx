import {
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CircleCheckIcon,
  CircleIcon,
  PanelLeftIcon,
  RotateCcwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import * as React from "react"

import { MarkdownView } from "./markdown-view"
import { Counts, FileIcon, PathText } from "./parts"
import {
  markViewed,
  toggleCollapsed,
  useReview,
  type FileMarks,
} from "./review-state"
import { useApprovalChanges } from "@/api/queries"
import {
  canRender,
  defaultView,
  reviewFile,
  type FileView,
  type ReviewFile,
} from "@/api/review"
import { DiffLineRow } from "@/components/chat/diff-block"
import { WrapToggle } from "@/components/chat/wrap-toggle"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block"
import { Dialog, DialogClose, DialogWideContent } from "@/components/ui/dialog"
import { Kbd } from "@/components/ui/kbd"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import { Skeleton } from "@/components/ui/skeleton"
import { scrollMotion, useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

import type { DiffLine } from "@jrnxf/tiller/chat/client"
import type { ChangeSummary } from "@platform/http/api-types"

import type { Decision } from "@/components/run/controls"

/** The answer buttons of the review, while the call waits. */
export type ReviewAnswer = {
  busy: boolean
  onAnswer: (decision: Decision) => void
}

/** A file over this many lines in the list gets a filter. */
const FILTER_FROM = 8

function sectionId(approvalId: string, path: string) {
  return `review-${approvalId}-${path.replace(/[^a-z0-9]/gi, "-")}`
}

/** A key that the review takes: not in a field, and with no modifier. */
function reviewKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return false
  if (event.metaKey || event.ctrlKey || event.altKey) return false
  const target = event.target
  if (!(target instanceof HTMLElement)) return true
  return !(
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  )
}

function AnswerButtons({
  answer,
  className,
}: {
  answer: ReviewAnswer
  className?: string
}) {
  return (
    <div className={cn("flex shrink-0 items-center gap-2", className)}>
      <Button
        size="sm"
        variant="outline"
        disabled={answer.busy}
        onClick={() => answer.onAnswer("deny")}
      >
        Deny
      </Button>
      <Button
        size="sm"
        disabled={answer.busy}
        onClick={() => answer.onAnswer("approve")}
      >
        Approve
      </Button>
    </div>
  )
}

/* ------------------------------------------------------------------
   One file
------------------------------------------------------------------ */

/**
 * The height of the diff of a file with no wrap: one line of the small code
 * block for each row, and the margin, border and padding of each break row
 * (`breakClass` of the diff block), in the padding of the block.
 */
function diffHeight(lines: readonly DiffLine[]): string {
  const breaks = lines.filter(
    (line) => line.kind === "gap" || line.kind === "cut",
  ).length
  return `calc(${lines.length} * 1.21875rem + ${breaks} * (1.25rem + 2px) + 1.25rem)`
}

function FileBody({
  file,
  view,
  wrap,
}: {
  file: ReviewFile
  view: FileView
  wrap: boolean
}) {
  if (file.omitted !== null) {
    return (
      <p className="px-4 py-5 text-center text-ui text-muted-foreground">
        {file.omitted === "binary"
          ? "A binary file. It does not show here."
          : "This file is too large to show here."}
      </p>
    )
  }
  if (view === "rendered" && file.text !== null) {
    return (
      <MarkdownView
        text={file.text}
        added={file.status === "modified" ? file.addedLines : null}
        className="px-6 py-5"
      />
    )
  }
  if (file.lines.length === 0) {
    return (
      <p className="px-4 py-5 text-center text-ui text-muted-foreground">
        {file.status === "type_changed"
          ? "The type of the file changed. Its text did not."
          : "The file has no lines."}
      </p>
    )
  }
  return (
    // A file out of view skips its style, layout and paint, so a review of
    // many files opens and scrolls at the cost of the files in view. Its
    // height until it shows is that of its lines with no wrap.
    <CodeBlock
      size="sm"
      variant="flush"
      className="[contain-intrinsic-height:auto_var(--diff-h)] [content-visibility:auto]"
      style={{ "--diff-h": diffHeight(file.lines) } as React.CSSProperties}
    >
      <CodeBlockContent lineNumbers wrap={wrap}>
        {file.lines.map((line, index) => (
          <DiffLineRow key={index} line={line} />
        ))}
      </CodeBlockContent>
    </CodeBlock>
  )
}

// A memo: a scroll moves the active file, and a mark changes one file, so
// the other files and their lines do not render again.
const FileSection = React.memo(function FileSection({
  approvalId,
  file,
  collapsed,
  viewed,
  view,
  phone,
  onMarks,
  onViewed,
}: {
  approvalId: string
  file: ReviewFile
  collapsed: boolean
  viewed: boolean
  view: FileView
  phone: boolean
  onMarks: (change: (marks: FileMarks) => FileMarks) => void
  onViewed: (path: string, on: boolean) => void
}) {
  const [wrap, setWrap] = React.useState(false)
  const viewedId = React.useId()
  const toggle = () => onMarks((m) => toggleCollapsed(m, file.path))
  const hasText = file.omitted === null && file.lines.length > 0
  return (
    <section
      id={sectionId(approvalId, file.path)}
      data-path={file.path}
      aria-label={file.path}
      className="border-b"
    >
      <div className="sticky top-0 z-10 flex h-10 items-center gap-2 border-b bg-background/95 px-2 backdrop-blur-sm">
        <Button
          variant="ghost"
          size="icon-xs"
          // The label says the state. The ghost button paints aria-expanded
          // as an open menu, so an open file would get a filled chevron.
          aria-label={collapsed ? "Show the file" : "Hide the file"}
          onClick={toggle}
        >
          <ChevronRightIcon
            className={cn(
              "transition-transform duration-150",
              !collapsed && "rotate-90",
            )}
          />
        </Button>
        <FileIcon status={file.status} className="size-3.5 shrink-0" />
        <button
          type="button"
          tabIndex={-1}
          onClick={toggle}
          className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
        >
          <PathText path={file.path} className="text-xs" />
          {file.added !== null && file.removed !== null && (
            <Counts
              added={file.added}
              removed={file.removed}
              className="shrink-0 text-xs"
            />
          )}
        </button>
        {/* A phone has no room for it next to the path, so a file there
            keeps its default view. */}
        {!collapsed && canRender(file) && !phone && (
          <SegmentedControl size="sm" aria-label="Show" className="shrink-0">
            {(["diff", "rendered"] as const).map((option) => (
              <SegmentedControlItem
                key={option}
                aria-pressed={view === option}
                data-pressed={view === option ? "" : undefined}
                onClick={() =>
                  onMarks((m) => ({
                    ...m,
                    views: { ...m.views, [file.path]: option },
                  }))
                }
              >
                {option === "diff" ? "Diff" : "Rendered"}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        )}
        {!collapsed && view === "diff" && hasText && !phone && (
          <WrapToggle wrap={wrap} onChange={setWrap} />
        )}
        <label
          htmlFor={viewedId}
          className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs text-muted-foreground select-none hover:bg-muted/60 has-data-checked:border-transparent has-data-checked:bg-muted has-data-checked:text-foreground"
        >
          <Checkbox
            id={viewedId}
            checked={viewed}
            onCheckedChange={(on) => onViewed(file.path, on)}
            className="size-3.5 after:hidden [&_svg]:size-3"
          />
          Viewed
        </label>
      </div>
      {!collapsed && <FileBody file={file} view={view} wrap={wrap} />}
    </section>
  )
})

/* ------------------------------------------------------------------
   The file list
------------------------------------------------------------------ */

/** One file of the list. A memo, so a step to the next file renders two rows. */
const TreeRow = React.memo(function TreeRow({
  file,
  on,
  viewed,
  onJump,
}: {
  file: ReviewFile
  on: boolean
  viewed: boolean
  onJump: (path: string) => void
}) {
  const cut = file.path.lastIndexOf("/") + 1
  return (
    <li>
      <button
        type="button"
        onClick={() => onJump(file.path)}
        aria-current={on ? "true" : undefined}
        title={file.path}
        className={cn(
          "flex w-full items-center gap-2 rounded-md px-2 py-1 text-left outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50",
          on && "bg-muted hover:bg-muted",
        )}
      >
        <FileIcon status={file.status} className="size-3.5 shrink-0" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              "truncate font-mono text-xs leading-5",
              viewed && "text-muted-foreground",
            )}
          >
            {file.path.slice(cut)}
          </span>
          {cut > 0 && (
            <span className="truncate font-mono text-xs leading-4 text-muted-foreground">
              {file.path.slice(0, cut - 1)}
            </span>
          )}
        </span>
        {viewed ? (
          <CircleCheckIcon
            aria-label="Viewed"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        ) : (
          <CircleIcon
            aria-label="Not viewed"
            className="size-3.5 shrink-0 text-muted-foreground/40"
          />
        )}
      </button>
    </li>
  )
})

function FileTree({
  files,
  marks,
  active,
  onJump,
}: {
  files: readonly ReviewFile[]
  marks: FileMarks
  active: string | null
  onJump: (path: string) => void
}) {
  const [query, setQuery] = React.useState("")
  const filter = files.length > FILTER_FROM
  const needle = query.trim().toLowerCase()
  const shown =
    needle === ""
      ? files
      : files.filter((file) => file.path.toLowerCase().includes(needle))
  return (
    <nav
      aria-label="Changed files"
      className="flex h-full w-64 shrink-0 flex-col border-r"
    >
      {filter && (
        <div className="shrink-0 p-2">
          <label className="flex h-7 items-center gap-1.5 rounded-md border bg-background px-2 text-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30">
            <SearchIcon
              aria-hidden
              className="size-3.5 text-muted-foreground"
            />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                // Esc empties the filter first, and closes the review only
                // when it is empty. The dialog does not check preventDefault,
                // so the key stops here.
                if (event.key === "Escape" && query !== "") {
                  event.preventDefault()
                  event.stopPropagation()
                  setQuery("")
                }
              }}
              aria-label="Filter files"
              placeholder="Filter files"
              className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
            />
          </label>
        </div>
      )}
      <ul
        className={cn(
          "min-h-0 flex-1 scrollbar-thin overflow-auto px-1.5 pb-2",
          !filter && "pt-2",
        )}
      >
        {shown.map((file) => (
          <TreeRow
            key={file.path}
            file={file}
            on={active === file.path}
            viewed={marks.viewed.has(file.path)}
            onJump={onJump}
          />
        ))}
        {shown.length === 0 && (
          <li className="px-2 py-1 text-xs text-muted-foreground">
            No file matches.
          </li>
        )}
      </ul>
    </nav>
  )
}

/* ------------------------------------------------------------------
   The page
------------------------------------------------------------------ */

/** The shape of the files while they load: a list and two files. */
function FilesSkeleton({ tree }: { tree: boolean }) {
  return (
    <div aria-hidden className="flex min-h-0 flex-1">
      {tree && (
        <div className="flex w-64 shrink-0 flex-col gap-1 border-r px-1.5 pt-2">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex items-center gap-2 px-2 py-1">
              <Skeleton className="size-3.5" />
              <div className="flex flex-1 flex-col gap-1">
                <Skeleton className="h-3 w-3/5" />
                <Skeleton className="h-2.5 w-2/5" />
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="min-w-0 flex-1">
        {[0, 1].map((file) => (
          <div key={file} className="border-b">
            <div className="flex h-10 items-center gap-2 border-b px-3">
              <Skeleton className="size-3.5" />
              <Skeleton className="h-3 w-56 max-w-1/2" />
            </div>
            <div className="flex flex-col gap-2 px-4 py-3">
              <Skeleton className="h-3 w-9/10" />
              <Skeleton className="h-3 w-7/10" />
              <Skeleton className="h-3 w-4/5" />
              <Skeleton className="h-3 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

type ReviewProps = {
  approvalId: string
  summary: ChangeSummary
  /** Null when the call has its answer. */
  answer: ReviewAnswer | null
}

/**
 * The review of the changed files of an approval, in a dialog over the app.
 * The chat stays behind it. Esc, the X and a click on the backdrop close it,
 * and the viewed marks and the scroll spot stay for the next open.
 */
export function ChangesReviewDialog({
  open,
  onClose,
  ...review
}: ReviewProps & {
  open: boolean
  onClose: () => void
}) {
  // The dialog takes the focus itself, so no button shows a focus ring when
  // it opens. J and K then work at once, and Tab goes to the first button.
  const popup = React.useRef<HTMLDivElement>(null)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      {/* A phone has no room to spare, so the review takes the whole screen. */}
      <DialogWideContent ref={popup} initialFocus={popup} aria-label="Changes">
        <ChangesReview {...review} />
      </DialogWideContent>
    </Dialog>
  )
}

function ChangesReview({ approvalId, summary, answer }: ReviewProps) {
  const phone = useIsPhone()
  const query = useApprovalChanges(approvalId)
  const review = useReview()
  const marks = review.marks(approvalId)
  const { update } = review
  const onMarks = React.useCallback(
    (change: (m: FileMarks) => FileMarks) => update(approvalId, change),
    [update, approvalId],
  )
  const files = React.useMemo(
    () => (query.data?.files ?? []).map(reviewFile),
    [query.data],
  )
  const scroller = React.useRef<HTMLDivElement>(null)
  const [active, setActive] = React.useState<string | null>(null)
  const current = active ?? files[0]?.path ?? null
  const total = query.data === undefined ? summary.files : files.length
  const seen = files.filter((file) => marks.viewed.has(file.path)).length
  const done = total > 0 && seen === total

  // The file of the last jump. A short file at the end cannot reach the top
  // of the scroll, so at the bottom it stays the active one.
  const jumped = React.useRef<string | null>(null)
  const jump = (path: string) => {
    const box = scroller.current
    const section = document.getElementById(sectionId(approvalId, path))
    if (box === null || section === null) return
    jumped.current = path
    box.scrollTo({ top: section.offsetTop, behavior: scrollMotion() })
    setActive(path)
  }

  // The file at the top of the scroll is the active one.
  const frame = React.useRef(0)
  const onScroll = () => {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => {
      const box = scroller.current
      if (box === null) return
      review.setScroll(approvalId, box.scrollTop)
      const top = box.getBoundingClientRect().top + 8
      let found = files[0]?.path ?? null
      for (const section of box.querySelectorAll<HTMLElement>(
        "section[data-path]",
      )) {
        if (section.getBoundingClientRect().top > top) break
        found = section.dataset.path ?? found
      }
      const bottom = box.scrollHeight - box.scrollTop - box.clientHeight < 2
      const target = jumped.current
      const later =
        target !== null &&
        files.findIndex((file) => file.path === target) >
          files.findIndex((file) => file.path === found)
      setActive(bottom && later ? target : found)
    })
  }
  React.useEffect(() => () => cancelAnimationFrame(frame.current), [])

  // The dialog opens again at the spot where the owner left the files. The
  // files render once they load, so the spot comes back at that time.
  const loaded = query.data !== undefined
  const restoreScroll = React.useEffectEvent(() => {
    const box = scroller.current
    if (box !== null) box.scrollTop = review.scroll(approvalId)
  })
  React.useLayoutEffect(() => {
    if (loaded) restoreScroll()
  }, [loaded])

  const step = (by: number) => {
    const index = files.findIndex((file) => file.path === current)
    const next = files[index + by]
    if (next !== undefined) jump(next.path)
  }

  const onViewed = (path: string, on: boolean) => {
    onMarks((m) => markViewed(m, path, on))
    // A file marked viewed folds, and the review goes on to the next one.
    if (on) {
      const index = files.findIndex((file) => file.path === path)
      const next = files[index + 1] ?? files[index]
      if (next !== undefined) requestAnimationFrame(() => jump(next.path))
    }
  }

  // The files take one handler for all renders, so their memo holds. It
  // calls the handler of the last render.
  const latestViewed = React.useRef(onViewed)
  React.useLayoutEffect(() => {
    latestViewed.current = onViewed
  })
  const onViewedStable = React.useCallback(
    (path: string, on: boolean) => latestViewed.current(path, on),
    [],
  )
  const latestJump = React.useRef(jump)
  React.useLayoutEffect(() => {
    latestJump.current = jump
  })
  const onJump = React.useCallback(
    (path: string) => latestJump.current(path),
    [],
  )

  const onKey = React.useEffectEvent((event: KeyboardEvent) => {
    // The dialog closes on Escape by itself.
    if (!reviewKey(event)) return
    if (event.key === "j") step(1)
    else if (event.key === "k") step(-1)
    else if (event.key === "v" && current !== null) {
      onViewed(current, !marks.viewed.has(current))
    } else return
    event.preventDefault()
  })
  React.useEffect(() => {
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const showTree = !phone && review.tree
  return (
    <section
      data-slot="changes-review"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-2.5">
        {!phone && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={
              review.tree ? "Hide the file list" : "Show the file list"
            }
            aria-pressed={review.tree}
            onClick={() => review.setTree(!review.tree)}
          >
            <PanelLeftIcon />
          </Button>
        )}
        <h2 className="text-sm font-medium">Changes</h2>
        {!phone && (
          <span className="text-xs whitespace-nowrap text-muted-foreground num">
            {summary.files} {summary.files === 1 ? "file" : "files"}
          </span>
        )}
        <Counts
          added={summary.added}
          removed={summary.removed}
          className="text-xs"
        />
        <span className="flex-1" />
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 text-xs whitespace-nowrap num",
            done ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {done && (
            <CircleCheckIcon aria-hidden className="size-3.5 text-pass" />
          )}
          {phone ? `${seen}/${total}` : `${seen} of ${total} viewed`}
        </span>
        {!phone && (
          <span className="ml-2 hidden items-center gap-1 text-xs text-muted-foreground xl:inline-flex">
            <Kbd>J</Kbd>
            <Kbd>K</Kbd> files
            <Kbd className="ml-1">V</Kbd> viewed
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Previous file"
          disabled={files.length === 0 || current === files[0]?.path}
          onClick={() => step(-1)}
        >
          <ChevronUpIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Next file"
          disabled={files.length === 0 || current === files.at(-1)?.path}
          onClick={() => step(1)}
        >
          <ChevronDownIcon />
        </Button>
        {!phone && answer !== null && (
          <>
            <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />
            <AnswerButtons answer={answer} />
          </>
        )}
        <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />
        <DialogClose
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Close"
              title="Close (Esc)"
              className="-mr-0.5"
            />
          }
        >
          <XIcon className="text-muted-foreground group-hover/button:text-foreground" />
        </DialogClose>
      </div>
      {query.data === undefined ? (
        query.isError ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <p role="alert" className="text-sm text-muted-foreground">
              The changed files did not load. {query.error.message}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void query.refetch()}
            >
              <RotateCcwIcon />
              Try again
            </Button>
          </div>
        ) : (
          <FilesSkeleton tree={showTree} />
        )
      ) : (
        <div className="flex min-h-0 flex-1">
          {showTree && (
            <FileTree
              files={files}
              marks={marks}
              active={current}
              onJump={onJump}
            />
          )}
          <div
            ref={scroller}
            onScroll={onScroll}
            className="relative min-h-0 min-w-0 flex-1 scrollbar-thin overflow-auto"
          >
            {files.map((file) => (
              <FileSection
                key={file.path}
                approvalId={approvalId}
                file={file}
                collapsed={marks.collapsed.has(file.path)}
                viewed={marks.viewed.has(file.path)}
                view={marks.views[file.path] ?? defaultView(file)}
                phone={phone}
                onMarks={onMarks}
                onViewed={onViewedStable}
              />
            ))}
            <p className="flex items-center justify-center gap-2 px-4 py-6 text-ui text-muted-foreground">
              {files.length === 0 ? (
                "The call changes no file."
              ) : done ? (
                <>
                  <CircleCheckIcon aria-hidden className="size-4 text-pass" />
                  You viewed all {files.length} files.
                </>
              ) : (
                <>
                  End of the changes. {files.length - seen} not marked viewed.
                </>
              )}
            </p>
          </div>
        </div>
      )}
      {/* On a phone the answer sits at the bottom, in reach of a thumb. */}
      {phone && answer !== null && (
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- the bar clears the home indicator of a phone, as the phone dock does
        <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-subtle px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]">
          <AnswerButtons answer={answer} />
        </div>
      )}
    </section>
  )
}
