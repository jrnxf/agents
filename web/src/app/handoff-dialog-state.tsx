import * as React from "react"

import type { ApiRunHandoff } from "@platform/http/api-types"

/** The start form that a passed run offers, and the run that offers it. */
export type HandoffOffer = {
  from: { runId: string; agentId: string; number: number }
  handoff: ApiRunHandoff
}

export type HandoffDialogApi = {
  offer: HandoffOffer | null
  /** Counts the opens, so each open gets a new form. */
  opened: number
  open: (offer: HandoffOffer) => void
  close: () => void
}

const HandoffDialogContext = React.createContext<HandoffDialogApi | null>(null)

export function HandoffDialogProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const [state, setState] = React.useState<{
    offer: HandoffOffer | null
    opened: number
  }>({ offer: null, opened: 0 })
  const api = React.useMemo<HandoffDialogApi>(
    () => ({
      ...state,
      open: (offer) => setState((last) => ({ offer, opened: last.opened + 1 })),
      close: () => setState((last) => ({ ...last, offer: null })),
    }),
    [state],
  )
  return (
    <HandoffDialogContext.Provider value={api}>
      {children}
    </HandoffDialogContext.Provider>
  )
}

/** The hand-off form, or null on a screen outside the shell. */
export function useOptionalHandoffDialog(): HandoffDialogApi | null {
  return React.useContext(HandoffDialogContext)
}
