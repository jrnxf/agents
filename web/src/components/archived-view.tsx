// The Archived view (desktop shell spec 5.17, issue 11): the archived
// threads, in place of the thin sidebar. The palette entry "Archived
// threads" opens it, and Esc or the back button goes back to the list. Its
// row menu gives Unarchive in place of Archive, so an archived thread can
// always come back. The default list leaves archived threads out, so the
// view follows `archived=only` of each source while it is open (thread
// protocol 5.21).
import { modelLabel, titleOf, type ListThread } from "@jrnxf/agents/chat/client"
import { Link } from "@tanstack/react-router"
import { ArrowLeftIcon, LaptopIcon, ServerIcon } from "lucide-react"
import * as React from "react"

import { useThreadList, useThreadListSnapshot } from "@/app/thread-list"
import { RowMenu } from "@/components/row-menu"
import {
  blocksThread,
  RunnerBanner,
  useRunnerView,
} from "@/components/runner-state"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

function ArchivedRow({
  thread,
  selected,
  onNavigate,
}: {
  thread: ListThread
  selected: boolean
  onNavigate?: () => void
}) {
  const { summary } = thread
  const PlaceIcon = thread.place === "mac" ? LaptopIcon : ServerIcon
  const place =
    thread.place === "mac" ? "Mac" : thread.place === "host" ? "Host" : "Remote"
  return (
    <div data-slot="thread-row" className="group/row relative grid">
      <Link
        to="/threads/$threadId"
        params={{ threadId: summary.id }}
        onClick={onNavigate}
        data-slot="archived-row"
        data-thread={summary.id}
        data-selected={selected || undefined}
        aria-current={selected ? "page" : undefined}
        className="col-start-1 row-start-1 flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 outline-none hover:bg-sidebar-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 data-selected:bg-sidebar-accent"
      >
        <span className="flex h-4 min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
          <span className="inline-flex h-4 shrink-0 items-center gap-0.75 rounded-xs bg-fg7 pr-1.25 pl-1 chip-size font-medium">
            <PlaceIcon aria-hidden className="size-[11px]" />
            {place}
          </span>
          <span className="truncate font-mono meta-size">
            {modelLabel(summary.model)}
          </span>
        </span>
        <span className="flex h-5 min-w-0 items-center">
          <span className="truncate text-ui text-foreground">
            {titleOf(summary)}
          </span>
        </span>
      </Link>
      <div
        data-slot="row-actions"
        className="absolute top-1 right-1 opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-aria-expanded:opacity-100"
      >
        <RowMenu thread={thread} />
      </div>
    </div>
  )
}

/** Rows in the shape of archived rows, while the list loads. */
function SkeletonRows() {
  return (
    <div
      data-slot="archived-skeleton"
      aria-hidden
      className="flex flex-col gap-0.5"
    >
      {[0, 1, 2, 3].map((n) => (
        <div key={n} className="flex flex-col gap-0.5 px-2 py-1.5">
          <div className="flex h-4 items-center gap-1.5">
            <Skeleton shape="chip" className="h-4 w-12" />
            <Skeleton className="h-3 w-20" />
          </div>
          <div className="flex h-5 items-center">
            <Skeleton className={cn("h-3.5", n % 2 === 0 ? "w-40" : "w-32")} />
          </div>
        </div>
      ))}
    </div>
  )
}

export function ArchivedView({
  selectedThread,
  onBack,
  onNavigate,
  className,
}: {
  selectedThread: string | undefined
  onBack: () => void
  onNavigate?: () => void
  className?: string
}) {
  const list = useThreadList()
  React.useEffect(() => list.followArchived(), [list])
  const snapshot = useThreadListSnapshot()
  const { archived } = snapshot
  // While the runner is down, the line of the runner says why the view is
  // empty, as over the list: no skeleton that never ends, and no "No
  // archived threads." after a read that failed.
  const runner = useRunnerView()
  const back = React.useRef<HTMLButtonElement>(null)
  // The view takes the focus, so Esc and the keys of the list reach it.
  React.useEffect(() => {
    back.current?.focus({ preventScroll: true })
  }, [])
  return (
    <div
      data-slot="archived-view"
      className={cn(
        "flex min-h-0 flex-col bg-sidebar text-ui leading-5",
        className,
      )}
    >
      <div className="flex h-11 shrink-0 items-center gap-1.5 pr-3 pl-2">
        <button
          ref={back}
          type="button"
          data-slot="archived-back"
          onClick={onBack}
          aria-label="Back to the threads"
          title="Back to the threads (Esc)"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4"
        >
          <ArrowLeftIcon aria-hidden />
        </button>
        <span className="text-ui font-semibold">Archived</span>
        {archived.length > 0 && (
          <span className="ml-auto meta-size text-muted-foreground num">
            {archived.length}
          </span>
        )}
      </div>
      <RunnerBanner />
      <nav
        aria-label="Archived threads"
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3"
      >
        {!snapshot.archivedLoaded
          ? !blocksThread(runner) && <SkeletonRows />
          : archived.length === 0
            ? runner.state === "ok" && (
                <p
                  data-slot="archived-empty"
                  className="px-2 py-1 text-xs text-muted-foreground"
                >
                  No archived threads.
                </p>
              )
            : archived.map((thread) => (
                <ArchivedRow
                  key={`${thread.source}:${thread.summary.id}`}
                  thread={thread}
                  selected={thread.summary.id === selectedThread}
                  onNavigate={onNavigate}
                />
              ))}
      </nav>
    </div>
  )
}
