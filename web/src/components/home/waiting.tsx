// "Waiting for you" at the top of Home (findings spec 5.9): each live run
// that waits for the owner, and each open handoff offer of the last 7d. The
// section is absent with no row.
import { Link } from "@tanstack/react-router"
import { ChevronRightIcon } from "lucide-react"
import * as React from "react"

import { waitingRows, type WaitingRow } from "@/api/home-view"
import { useDismissHandoff, useSuspenseHandoffs } from "@/api/queries"
import { useLive } from "@/app/live-runs"
import { HandoffButton } from "@/components/handoff-dialog"
import { Dot, sectionLabel } from "@/components/home/parts"
import { SectionLabel, rowFocus } from "@/components/page"
import { Button } from "@/components/ui/button"
import { useMinute } from "@/hooks/use-minute"
import { remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

/**
 * The number of rows of the last visit, so the skeleton of Home keeps the
 * place of the section and the lists under it do not move.
 */
export const WAITING_SHOWN = "home-waiting-rows"

/**
 * The columns: time, dot, text, actions. Each row takes them as a subgrid,
 * so the actions of all rows start on one line.
 */
export const waitingGrid =
  "grid grid-cols-[max-content_0.375rem_minmax(0,1fr)_max-content] gap-x-3"
export const waitingRow =
  "col-span-full grid min-h-9 grid-cols-subgrid items-center rounded-lg px-2 py-1 text-ui leading-5"

function RowText({ row, word }: { row: WaitingRow; word: string }) {
  return (
    <span className="truncate text-muted-foreground">
      <span className="font-mono font-medium text-foreground">{row.agent}</span>
      <span className="mr-2 ml-1.5 font-mono text-xs num">#{row.n}</span>
      <span className="mr-2 font-medium text-foreground">{word}</span>
      {row.text}
    </span>
  )
}

function QuestionRow({
  row,
}: {
  row: Extract<WaitingRow, { kind: "question" }>
}) {
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: row.thread }}
      data-run={row.id}
      className={cn(waitingRow, rowFocus)}
    >
      <span className="text-xs text-muted-foreground num">{row.time}</span>
      <Dot kind="warn" label="Waiting for you" />
      <RowText row={row} word="Needs you" />
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        Answer
        <ChevronRightIcon aria-hidden className="size-3" />
      </span>
    </Link>
  )
}

type OfferWaitingRow = Extract<WaitingRow, { kind: "offer" }>

/**
 * The refuse and take buttons of a handoff offer. The "Needs you" group of
 * the thread panel shows them too.
 */
export function OfferActions({
  row,
  className,
}: {
  row: OfferWaitingRow
  className?: string
}) {
  const dismiss = useDismissHandoff(row.id)
  return (
    <span className={cn("flex items-center gap-1", className)}>
      <Button
        variant="ghost"
        size="xs"
        disabled={dismiss.isPending}
        onClick={() => dismiss.mutate()}
      >
        Dismiss
      </Button>
      <HandoffButton offer={row.offer} className="h-6 px-2 text-xs" />
    </span>
  )
}

function OfferRow({ row }: { row: OfferWaitingRow }) {
  return (
    <div data-run={row.id} data-offer className={waitingRow}>
      <span className="text-xs text-muted-foreground num">{row.time}</span>
      <Dot kind="solid" label="Handoff offer" />
      <Link
        to="/runs/$runId"
        params={{ runId: row.id }}
        className="min-w-0 truncate rounded-sm outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <RowText row={row} word={`Offers ${row.offer.handoff.label}`} />
      </Link>
      <OfferActions row={row} />
    </div>
  )
}

export function WaitingForYou({ className }: { className?: string }) {
  const { data } = useSuspenseHandoffs()
  const live = useLive()
  const now = useMinute()
  const { rows, more } = waitingRows(live, data.runs, now)
  React.useEffect(() => {
    remember(WAITING_SHOWN, rows.length)
  }, [rows.length])
  if (rows.length === 0) return null
  return (
    <section data-section="waiting" className={className}>
      <SectionLabel className={sectionLabel} count={rows.length + more}>
        Waiting for you
      </SectionLabel>
      <div className={cn(waitingGrid, "mt-1")}>
        {rows.map((row) =>
          row.kind === "question" ? (
            <QuestionRow key={row.id} row={row} />
          ) : (
            <OfferRow key={row.id} row={row} />
          ),
        )}
      </div>
      {more > 0 && (
        <Link
          to="/runs"
          className="mt-1 inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="num">{more}</span> more in the run feed
          <ChevronRightIcon aria-hidden className="size-3" />
        </Link>
      )}
    </section>
  )
}
