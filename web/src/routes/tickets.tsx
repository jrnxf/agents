// The Tickets screen (app shape spec 5.2 item 6): the ticket graph of each
// list that waits, runs or ended lately, on a page of its own. The Overview
// keeps only a line for each ticket question.
import { Suspense } from "react"

import { useSuspenseTickets } from "@/api/queries"
import { showTickets } from "@/api/tickets-view"
import { TicketsSkeleton } from "@/app/skeletons"
import { PageHeader } from "@/components/page"
import { TicketsCount, TicketsSection } from "@/components/ticket-graph"
import { TicketsBoundary } from "@/components/tickets-card"
import { useHashTarget } from "@/hooks/use-hash-target"

/** The body of the screen: it scrolls under the header, 24px from the sidebar. */
export const ticketsBody = "min-h-0 flex-1 overflow-y-auto px-6 pt-6 pb-10"

/** The graph is as wide as the page, up to a cap, so a node stays a card. */
export const ticketsWidth = "max-w-[64rem]"

export function TicketsScreen() {
  useHashTarget()
  return (
    <div data-screen="tickets" className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Tickets"
        sub={
          <Suspense fallback={null}>
            <TicketsCount />
          </Suspense>
        }
      />
      <div className={ticketsBody}>
        <TicketsBoundary className={ticketsWidth}>
          <Suspense
            fallback={
              <TicketsSkeleton labeled={false} className={ticketsWidth} />
            }
          >
            <TicketsGraph />
          </Suspense>
        </TicketsBoundary>
      </div>
    </div>
  )
}

function TicketsGraph() {
  const { data } = useSuspenseTickets()
  if (!showTickets(data)) {
    return (
      <p
        data-section="no-tickets"
        className="max-w-[40rem] rounded-xl border px-3.5 py-5 text-ui leading-5 text-muted-foreground"
      >
        No ticket lists now. A list shows here while it waits for your answer,
        while it runs, and for a while after it ends.
      </p>
    )
  }
  return <TicketsSection labeled={false} className={ticketsWidth} />
}
