import * as React from "react"

import type { ApiRunHandoff } from "@platform/http/api-types"

/** The start form that a passed run offers, and the run that offers it. */
export type HandoffOffer = {
  from: { runId: string; agentId: string; number: number }
  handoff: ApiRunHandoff
}

export type HandoffDialogApi = {
  offer: HandoffOffer | null
  open: (offer: HandoffOffer) => void
  close: () => void
}

const HandoffDialogContext = React.createContext<HandoffDialogApi | null>(null)

export function HandoffDialogProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const [offer, setOffer] = React.useState<HandoffOffer | null>(null)
  const api = React.useMemo<HandoffDialogApi>(
    () => ({ offer, open: setOffer, close: () => setOffer(null) }),
    [offer]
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
