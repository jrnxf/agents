import * as React from "react"

type StartDialogState = { open: boolean; agent: string | null }

type StartDialogApi = {
  state: StartDialogState
  /** Open the dialog, with an agent picked when the caller knows one. */
  openFor: (agent?: string) => void
  close: () => void
}

const StartDialogContext = React.createContext<StartDialogApi | null>(null)

export function StartDialogProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const [state, setState] = React.useState<StartDialogState>({
    open: false,
    agent: null,
  })
  const api = React.useMemo<StartDialogApi>(
    () => ({
      state,
      openFor: (agent) => setState({ open: true, agent: agent ?? null }),
      close: () => setState((s) => ({ ...s, open: false })),
    }),
    [state]
  )
  return (
    <StartDialogContext.Provider value={api}>
      {children}
    </StartDialogContext.Provider>
  )
}

export function useStartDialog(): StartDialogApi {
  const ctx = React.useContext(StartDialogContext)
  if (!ctx) throw new Error("useStartDialog outside StartDialogProvider")
  return ctx
}
