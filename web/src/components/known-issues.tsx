import { useQuery } from "@tanstack/react-query"
// The parts of the Known issues screen (findings spec 5.8): a row of a
// finding, the state actions with their note, and the panel with the
// signature and the sightings.
import { Link } from "@tanstack/react-router"
import { EllipsisIcon, ExternalLinkIcon } from "lucide-react"
import * as React from "react"

import {
  findingActions,
  findingRow,
  sightingRows,
  stateLabel,
  type FindingRow,
  type SightingRow,
} from "@/api/findings-view"
import { findingQuery, useUpdateFinding } from "@/api/queries"
import { HandoffButton } from "@/components/handoff-dialog"
import { Dot, type DotKind } from "@/components/overview/parts"
import { Mono, SectionLabel } from "@/components/page"
import { Button, buttonVariants } from "@/components/ui/button"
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
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type { ApiFinding, ApiFindingState } from "@platform/http/api-types"

/**
 * The groups of the last visit, as [label, rows], so the skeleton of the
 * next visit takes their shape.
 */
export const FINDING_GROUPS = "known-issues-groups"

/** The list of a state: rows with a line between them. */
export const findingList = "mt-2 divide-y overflow-hidden rounded-xl border"

/**
 * The columns of a row: the dot, the words, the buttons. In a narrow list
 * the buttons go under the words.
 */
export const findingGrid =
  "grid grid-cols-[0.375rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 px-3.5 py-2.5 text-ui leading-5 @2xl/issues:grid-cols-[0.375rem_minmax(0,1fr)_auto] @2xl/issues:items-center"

export const findingButtons =
  "col-start-2 flex flex-wrap items-center gap-1.5 @2xl/issues:col-start-3 @2xl/issues:row-start-1 @2xl/issues:justify-end"

export const stateDot: Record<ApiFindingState, DotKind> = {
  open: "warn",
  known: "ring",
  fixed: "pass",
}

const small = "text-xs leading-5 text-muted-foreground"

const textLink =
  "rounded-sm underline decoration-foreground/30 underline-offset-2 outline-none hover:text-foreground hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"

/** "flake · acme/app · seen 4 times · first 3d ago · last 18m ago". */
function Meta({ row }: { row: FindingRow }) {
  const parts = [
    row.repository ?? "No repository",
    row.seen,
    `first ${row.firstSeen}`,
    `last ${row.lastSeen}`,
  ]
  return (
    <span className={cn(small, "block num")}>
      <span className="font-mono">{row.kind}</span>
      {parts.map((part) => (
        <React.Fragment key={part}>
          <span aria-hidden className="mx-1.5">
            ·
          </span>
          <span className="whitespace-nowrap">{part}</span>
        </React.Fragment>
      ))}
    </span>
  )
}

/**
 * A state change with an optional note (spec 5.8). An empty note clears the
 * old one, as the note says why the state is what it is.
 */
function StateDialog({
  finding,
  to,
  onClose,
}: {
  finding: Pick<FindingRow, "id" | "title">
  to: { state: ApiFindingState; label: string } | null
  onClose: () => void
}) {
  const update = useUpdateFinding(finding.id)
  const [note, setNote] = React.useState("")
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (to === null) return
    update.mutate(
      { state: to.state, note: note.trim() === "" ? null : note.trim() },
      { onSuccess: onClose },
    )
  }
  return (
    <Dialog
      open={to !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onOpenChangeComplete={(open) => {
        if (!open) {
          setNote("")
          update.reset()
        }
      }}
    >
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{to?.label}</DialogTitle>
            <DialogDescription className="break-words">
              {finding.title}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={`note-${finding.id}`}>Note (optional)</Label>
            <Input
              id={`note-${finding.id}`}
              value={note}
              maxLength={200}
              placeholder={to?.state === "known" ? "Ticket #301" : ""}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          {update.error && (
            <p role="alert" className="text-xs text-destructive">
              {update.error.message}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={update.isPending}>
              {to?.label}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The actions of a finding: a menu that opens the note dialog. */
export function FindingActions({
  finding,
  className,
}: {
  finding: Pick<FindingRow, "id" | "title" | "state">
  className?: string
}) {
  const [to, setTo] = React.useState<{
    state: ApiFindingState
    label: string
  } | null>(null)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={`Change the state of ${finding.title}`}
              className={className}
            />
          }
        >
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-36">
          {findingActions(finding.state).map((action) => (
            <DropdownMenuItem
              key={action.state}
              data-act={action.state}
              onClick={() => setTo(action)}
            >
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <StateDialog finding={finding} to={to} onClose={() => setTo(null)} />
    </>
  )
}

function FindingLink({ link }: { link: NonNullable<FindingRow["link"]> }) {
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noreferrer"
      className={cn(buttonVariants({ variant: "outline", size: "sm" }), "num")}
    >
      {link.label}
      <ExternalLinkIcon aria-hidden />
    </a>
  )
}

export function FindingLine({
  row,
  onOpen,
}: {
  row: FindingRow
  onOpen: (id: string) => void
}) {
  return (
    <div data-finding={row.id} data-state={row.state} className={findingGrid}>
      <Dot
        kind={stateDot[row.state]}
        label={stateLabel[row.state]}
        className="mt-2 @2xl/issues:mt-0 @2xl/issues:translate-y-[0.4375rem] @2xl/issues:self-start"
      />
      <span className="min-w-0">
        <button
          type="button"
          onClick={() => onOpen(row.id)}
          className="block max-w-full truncate rounded-sm text-left font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {row.title}
        </button>
        <Meta row={row} />
        {row.note && (
          <span className={cn(small, "block truncate")}>{row.note}</span>
        )}
      </span>
      <span className={findingButtons}>
        {row.link && <FindingLink link={row.link} />}
        {row.offer && <HandoffButton offer={row.offer} />}
        <FindingActions finding={row} />
      </span>
    </div>
  )
}

function SightingLine({ row }: { row: SightingRow }) {
  return (
    <li data-sighting={row.runId} className="grid gap-0.5 px-3.5 py-2.5">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-ui leading-5">
        {row.run === null ? (
          <span className="text-muted-foreground">A deleted run</span>
        ) : (
          <Link
            to="/runs/$runId"
            params={{ runId: row.runId }}
            className={cn(textLink, "font-medium num")}
          >
            <Mono className="mr-1.5">{row.agentId}</Mono>
            {row.run}
          </Link>
        )}
        <span
          className={cn(
            small,
            row.outcome === "reopened" && "font-medium text-attn",
          )}
        >
          {row.outcomeLabel}
        </span>
        <span className={cn(small, "ml-auto num")}>{row.seen}</span>
      </span>
      {(row.link || row.commit) && (
        <span className={cn(small, "flex flex-wrap gap-x-3 num")}>
          {row.link && (
            <a
              href={row.link.url}
              target="_blank"
              rel="noreferrer"
              className={textLink}
            >
              {row.link.label}
            </a>
          )}
          {row.commit && <span className="font-mono">{row.commit}</span>}
        </span>
      )}
      {row.detail && (
        <span className={cn(small, "break-words whitespace-pre-wrap")}>
          {row.detail}
        </span>
      )}
    </li>
  )
}

/** The sightings while they load: three rows in the shape of a sighting. */
function SightingsSkeleton({ count }: { count: number }) {
  return (
    <ul aria-busy className={findingList}>
      {Array.from({ length: Math.min(count, 5) }, (_, i) => (
        <li key={i} className="grid gap-0.5 px-3.5 py-2.5">
          <span className="flex h-5 items-center gap-2">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3 w-16" />
            <Skeleton className="ml-auto h-3 w-10" />
          </span>
        </li>
      ))}
    </ul>
  )
}

function Sightings({ finding }: { finding: ApiFinding }) {
  const detail = useQuery(findingQuery(finding.id))
  const now = useMinute()
  if (detail.error) {
    return (
      <p role="alert" className="mt-2 text-xs text-destructive">
        The sightings did not load. {detail.error.message}
      </p>
    )
  }
  if (detail.data === undefined) {
    return <SightingsSkeleton count={finding.count} />
  }
  return (
    <ul className={findingList}>
      {sightingRows(detail.data.sightings, finding.repository, now).map(
        (row) => (
          <SightingLine key={row.runId} row={row} />
        ),
      )}
    </ul>
  )
}

/**
 * The panel of a finding (spec 5.8): its state, its signature, the note,
 * the link and the sightings, newest first. The list gives the finding, so
 * only the sightings wait for a read.
 */
export function FindingPanel({
  finding,
  onClose,
}: {
  finding: ApiFinding | null
  onClose: () => void
}) {
  const now = useMinute()
  // The panel keeps the last finding while it closes, so its text does not
  // go blank in the fade.
  const [shown, setShown] = React.useState(finding)
  if (finding !== null && finding !== shown) setShown(finding)
  const row = shown === null ? null : findingRow(shown, now)
  return (
    <Sheet
      open={finding !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <SheetContent
        data-panel="finding"
        className="w-full overflow-y-auto sm:max-w-md"
      >
        {shown !== null && row !== null && (
          <>
            <SheetHeader>
              {/* The right padding keeps the words off the close button. */}
              <div className="grid gap-1.5 pr-8 break-words">
                <span className={cn(small, "flex items-center gap-1.5")}>
                  <Dot kind={stateDot[row.state]} />
                  {stateLabel[row.state]}
                  <span aria-hidden>·</span>
                  <span className="font-mono">{row.kind}</span>
                  <span aria-hidden>·</span>
                  <span className="truncate">
                    {row.repository ?? "No repository"}
                  </span>
                </span>
                <SheetTitle>{row.title}</SheetTitle>
                <SheetDescription>
                  <span className="text-xs num">
                    {row.seen}, first {row.firstSeen}, last {row.lastSeen}
                  </span>
                </SheetDescription>
              </div>
            </SheetHeader>
            <div className="-mt-4 grid gap-5 px-4 pb-6">
              <div className="flex flex-wrap items-center gap-1.5">
                {row.offer && <HandoffButton offer={row.offer} />}
                {row.link && <FindingLink link={row.link} />}
                <FindingActions finding={row} />
              </div>
              {row.note && (
                <section>
                  <SectionLabel>Note</SectionLabel>
                  <p className="mt-1 text-ui leading-5 break-words">
                    {row.note}
                  </p>
                </section>
              )}
              <section>
                <SectionLabel>Signature</SectionLabel>
                <p className="mt-1 rounded-lg border bg-subtle px-3 py-2 font-mono text-xs leading-5 break-all">
                  {shown.signature}
                </p>
              </section>
              <section>
                <SectionLabel>Sightings</SectionLabel>
                <Sightings finding={shown} />
              </section>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
