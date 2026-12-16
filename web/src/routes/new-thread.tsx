// The new thread page (app shape spec 4.2 and 6.1). The app opens on it. Until
// the composer review ends, it shows the fields of the start dialog, from the
// same form.
import { useRouterState } from "@tanstack/react-router"
import * as React from "react"

import { useSuspenseAgents } from "@/api/queries"
import { startableAgents } from "@/api/view"
import { PageHeader } from "@/components/page"
import { StartForm, startFooter } from "@/components/start-dialog"

/** The look of the card that holds the start form on the page. */
export const newThreadCard =
  "mx-auto flex w-full max-w-md flex-col rounded-xl border bg-card pt-5"

function PageFooter({ children }: { children: React.ReactNode }) {
  return <div className={startFooter}>{children}</div>
}

export function NewThreadScreen({ agent }: { agent: string | undefined }) {
  const { data: agents } = useSuspenseAgents()
  const canStart = startableAgents(agents).length > 0
  const inputRef = React.useRef<HTMLTextAreaElement>(null)
  // The "New thread" row and the N key ask for the focus, as the dialog
  // took it. A first load and a link leave it on the page, so the one-key
  // shortcuts still work.
  const focusKey = useRouterState({
    select: (s) =>
      s.location.state.startFocus === true ? s.location.state.key : null,
  })
  React.useEffect(() => {
    if (focusKey !== null) inputRef.current?.focus()
  }, [focusKey])
  return (
    <div data-screen="new-thread" className="flex h-full min-h-0 flex-col">
      <PageHeader title="New thread" />
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8">
        {canStart ? (
          <div data-slot="start-page-form" className={newThreadCard}>
            <StartForm
              active
              agent={agent ?? null}
              input=""
              inputRef={inputRef}
              Footer={PageFooter}
            />
          </div>
        ) : (
          <p className="mx-auto max-w-md text-ui text-muted-foreground">
            No agent can start by hand. Give an agent a manual trigger to start
            a thread here.
          </p>
        )}
      </div>
    </div>
  )
}
