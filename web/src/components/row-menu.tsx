// The row menu (desktop shell spec 5.17, issue 11): on ⋯ and on a right-click
// of a thin row or a band. Open, Rename, Copy link, Snooze, Dismiss, Archive
// and Delete. The menu is the same on both kinds of thread: what the host
// API cannot do shows, off. The Archived view gives Unarchive in place of
// Archive. The thin sidebar shows it in its `rowActions` slot.
import {
  isSnoozed,
  NO_HOST_PATH,
  SourceError,
  titleOf,
  type ListThread,
} from "@jrnxf/agents/chat/client"
import { useNavigate } from "@tanstack/react-router"
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckCheckIcon,
  EllipsisIcon,
  LinkIcon,
  PencilIcon,
  SquareArrowOutUpRightIcon,
  Trash2Icon,
} from "lucide-react"
import * as React from "react"

import { LINK_SCHEME } from "../../../desktop/contract"
import { useThreadList, useThreadListSnapshot } from "@/app/thread-list"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { keyLabel, keyRow } from "@/lib/keys"
import { shell } from "@/lib/shell"

/** The longest title: the host API takes 1 to 60 characters. */
const MAX_TITLE = 60

/** 09:00 of the next day, in the time of this device (spec 5.17). */
export function tomorrowAt9(now: number): number {
  const date = new Date(now)
  date.setDate(date.getDate() + 1)
  date.setHours(9, 0, 0, 0)
  return date.getTime()
}

/** The link of a thread: the app link in the shell, the page in a browser. */
export function threadLink(thread: string): string {
  const path = `threads/${encodeURIComponent(thread)}`
  return shell ? `${LINK_SCHEME}://${path}` : `${location.origin}/${path}`
}

function failed(what: string, error: unknown) {
  const message =
    error instanceof SourceError && error.code === NO_HOST_PATH
      ? error.message
      : error instanceof Error
        ? error.message
        : String(error)
  toast.add({
    title: `Could not ${what}`,
    description: message,
    timeout: 8_000,
  })
}

/** The actions of a row, each with its toast. The S key uses `snooze`. */
export function useRowActions() {
  const list = useThreadList()
  return React.useMemo(
    () => ({
      async snooze(thread: ListThread) {
        try {
          await list.snooze(thread.summary.id, tomorrowAt9(Date.now()))
          toast.add({
            title: "Snoozed until tomorrow",
            description: titleOf(thread.summary),
            timeout: 4_000,
          })
        } catch (error) {
          failed("snooze the thread", error)
        }
      },
      async wake(thread: ListThread) {
        try {
          await list.wake(thread.summary.id)
        } catch (error) {
          failed("wake the thread", error)
        }
      },
      async dismiss(thread: ListThread) {
        try {
          await list.dismiss(thread.summary.id)
        } catch (error) {
          failed("dismiss the thread", error)
        }
      },
      async archive(thread: ListThread, archived: boolean) {
        try {
          await list.archive(thread.summary.id, archived)
        } catch (error) {
          failed(
            archived ? "archive the thread" : "unarchive the thread",
            error,
          )
        }
      },
      async remove(thread: ListThread) {
        try {
          await list.remove(thread.summary.id)
        } catch (error) {
          failed("delete the thread", error)
        }
      },
      async rename(thread: ListThread, title: string) {
        try {
          await list.rename(thread.summary.id, title)
        } catch (error) {
          failed("rename the thread", error)
        }
      },
    }),
    [list],
  )
}

/**
 * The ⋯ button: it covers the status of the row on hover, so it has the
 * color of the sidebar under it.
 */
const triggerClass =
  "inline-flex size-6 items-center justify-center rounded-md bg-sidebar text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-sidebar-accent aria-expanded:text-foreground [&_svg]:size-4"

/** The point of a right-click, as the anchor of the menu. */
function pointAnchor(x: number, y: number) {
  return {
    getBoundingClientRect: () =>
      DOMRect.fromRect({ x, y, width: 0, height: 0 }),
  }
}

export function RowMenu({ thread }: { thread: ListThread }) {
  const navigate = useNavigate()
  const snapshot = useThreadListSnapshot()
  const actions = useRowActions()
  const [open, setOpen] = React.useState(false)
  const [point, setPoint] = React.useState<ReturnType<
    typeof pointAnchor
  > | null>(null)
  const [renaming, setRenaming] = React.useState(false)
  const [deleting, setDeleting] = React.useState(false)
  const trigger = React.useRef<HTMLButtonElement>(null)
  const { summary } = thread
  const host = thread.place === "host"
  const snoozed = isSnoozed(thread, snapshot.marks, snapshot.now)
  const archived = summary.archived

  // A right-click on the row opens the menu at the pointer.
  React.useEffect(() => {
    const row = trigger.current?.closest('[data-slot="thread-row"]')
    if (!(row instanceof HTMLElement)) return
    const onContext = (event: MouseEvent) => {
      event.preventDefault()
      setPoint(pointAnchor(event.clientX, event.clientY))
      setOpen(true)
    }
    row.addEventListener("contextmenu", onContext)
    return () => row.removeEventListener("contextmenu", onContext)
  }, [])

  const snoozeKey = keyLabel(keyRow("snooze").chord)
  return (
    <>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setPoint(null)
        }}
      >
        <DropdownMenuTrigger
          ref={trigger}
          data-slot="row-menu-trigger"
          render={
            <button
              type="button"
              aria-label={`Actions for ${titleOf(summary)}`}
              className={triggerClass}
            />
          }
        >
          <EllipsisIcon aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          data-slot="row-menu"
          align="end"
          {...(point === null ? {} : { anchor: point, align: "start" })}
          className="w-auto min-w-52"
        >
          <DropdownMenuItem
            onClick={() =>
              void navigate({
                to: "/threads/$threadId",
                params: { threadId: summary.id },
              })
            }
          >
            <SquareArrowOutUpRightIcon aria-hidden />
            Open
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setRenaming(true)}>
            <PencilIcon aria-hidden />
            Rename…
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              navigator.clipboard.writeText(threadLink(summary.id)).then(
                () => toast.add({ title: "Link copied", timeout: 3_000 }),
                (error: unknown) => failed("copy the link", error),
              )
            }}
          >
            <LinkIcon aria-hidden />
            Copy link
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {snoozed ? (
            <DropdownMenuItem onClick={() => void actions.wake(thread)}>
              <AlarmClockOffIcon aria-hidden />
              Wake now
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onClick={() => void actions.snooze(thread)}>
              <AlarmClockIcon aria-hidden />
              Snooze until tomorrow
              <DropdownMenuShortcut>{snoozeKey}</DropdownMenuShortcut>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            disabled={archived}
            onClick={() => void actions.dismiss(thread)}
          >
            <CheckCheckIcon aria-hidden />
            Dismiss
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={host}
            onClick={() => void actions.archive(thread, !archived)}
          >
            {archived ? (
              <ArchiveRestoreIcon aria-hidden />
            ) : (
              <ArchiveIcon aria-hidden />
            )}
            {archived ? "Unarchive" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={host}
            onClick={() => setDeleting(true)}
          >
            <Trash2Icon aria-hidden />
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <RenameDialog
        open={renaming}
        onOpenChange={setRenaming}
        title={titleOf(summary)}
        onRename={(title) => void actions.rename(thread, title)}
      />
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent data-slot="delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this thread?</AlertDialogTitle>
            <AlertDialogDescription>
              “{titleOf(summary)}” and its log leave this Mac. You cannot undo
              this.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setDeleting(false)
                void actions.remove(thread)
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function RenameDialog({
  open,
  onOpenChange,
  title,
  onRename,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  onRename: (title: string) => void
}) {
  // The title can be a first line of up to 120 characters (the title rule of
  // chat/protocol), longer than the host API takes: the field starts with
  // the part that fits, so Rename never opens off.
  const start = title.slice(0, MAX_TITLE).trim()
  const [text, setText] = React.useState(start)
  const [wasOpen, setWasOpen] = React.useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) setText(start)
  }
  const next = text.trim()
  const valid = next !== "" && next.length <= MAX_TITLE
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="rename-dialog">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (!valid) return
            onOpenChange(false)
            if (next !== title) onRename(next)
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename the thread</DialogTitle>
            <DialogDescription>
              The name shows in the list and on the thread page.
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label="Name"
            value={text}
            maxLength={MAX_TITLE}
            onChange={(event) => setText(event.target.value)}
            onFocus={(event) => event.target.select()}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
