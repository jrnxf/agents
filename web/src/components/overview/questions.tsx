// The ticket questions of the Overview (app shape spec 5.2): one line for
// each blocker card that asks the owner, and each line opens its card on the
// Tickets screen. With none, the section is absent.
import { Link } from "@tanstack/react-router"
import { ChevronRightIcon } from "lucide-react"
import * as React from "react"

import { useSuspenseTickets } from "@/api/queries"
import { ticketQuestions } from "@/api/tickets-view"
import { Dot } from "@/components/overview/parts"
import { SectionLabel } from "@/components/page"
import { useMinute } from "@/hooks/use-minute"
import { remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

/**
 * The number of lines of the last visit, so the skeleton of the Overview
 * keeps the place of the section and the sections under it do not move.
 */
export const QUESTIONS_SHOWN = "overview-question-lines"

/** The text of a line starts on the text edge of the Fleet tiles. */
export const lineInset = "px-3"

/** One line: the dot, the question, its repository and what waits. */
export const questionLine =
  "flex h-8 min-w-0 items-center gap-2 rounded-md text-ui leading-5"

export function TicketQuestions() {
  const { data } = useSuspenseTickets()
  const now = useMinute()
  const questions = ticketQuestions(data, now)
  React.useEffect(() => {
    remember(QUESTIONS_SHOWN, questions.length)
  })
  if (questions.length === 0) return null
  return (
    <section data-section="ticket-questions" className="min-w-0">
      <SectionLabel className={lineInset}>
        Ticket questions{" "}
        <span className="font-normal num">{questions.length}</span>
      </SectionLabel>
      <ul className="mt-1 grid">
        {questions.map((q) => (
          <li key={q.card.id} className="min-w-0">
            <Link
              to="/tickets"
              hash={`ticket-card-${q.card.id}`}
              data-question={q.card.id}
              className={cn(
                questionLine,
                lineInset,
                "outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
              )}
            >
              <Dot kind="warn" />
              <span className="flex-none font-medium">{q.headline}</span>
              <span className="truncate text-muted-foreground">
                <span className="font-mono text-xs">{q.card.repository}</span>
                <span className="mx-1.5">·</span>
                <span className="num">{q.waitLine}</span>
              </span>
              <ChevronRightIcon
                aria-hidden
                className="ml-auto size-3 flex-none text-muted-foreground"
              />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
