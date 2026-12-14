import * as React from "react"

type StartDialogState = {
  open: boolean
  agent: string | null
  /** The text that the form opens with, such as the input of a run again. */
  input: string
}

export type StartDialogApi = {
  state: StartDialogState
  /**
   * Open the dialog, with an agent picked when the caller knows one, and its
   * text filled in when the caller has one.
   */
  openFor: (agent?: string, input?: string) => void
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
    input: "",
  })
  const api = React.useMemo<StartDialogApi>(
    () => ({
      state,
      openFor: (agent, input) =>
        setState({ open: true, agent: agent ?? null, input: input ?? "" }),
      close: () => setState((s) => ({ ...s, open: false })),
    }),
    [state],
  )
  return (
    <StartDialogContext.Provider value={api}>
      {children}
    </StartDialogContext.Provider>
  )
}

/** The start dialog, or null on a screen outside the shell. */
export function useOptionalStartDialog(): StartDialogApi | null {
  return React.useContext(StartDialogContext)
}

export function useStartDialog(): StartDialogApi {
  const ctx = React.useContext(StartDialogContext)
  if (!ctx) throw new Error("useStartDialog outside StartDialogProvider")
  return ctx
}
