// What the lines of the conversation share with the composer (thread
// screens issue 07): the client and the thread for "Retry", and the field
// of the composer, which a cut turn that waits gives the focus. The thread
// page puts it around the thread view, so the turns and the composer slot
// both read it.
import * as React from "react"

import type { ProtocolClient } from "@/api/protocol-client"

export type ThreadActions = {
  client: ProtocolClient
  threadId: string
  /** The field of the composer. The composer sets it. */
  field: React.RefObject<HTMLTextAreaElement | null>
  /**
   * The cut turns that had their one chance at the focus. A turn takes the
   * focus once, when it shows: not again on each render.
   */
  focused: Set<string>
}

const ThreadActionsContext = React.createContext<ThreadActions | null>(null)

export function ThreadActionsProvider({
  client,
  threadId,
  children,
}: {
  client: ProtocolClient
  threadId: string
  children: React.ReactNode
}) {
  const field = React.useRef<HTMLTextAreaElement | null>(null)
  // A new thread starts with no turn that had the focus.
  const value = React.useMemo(
    () => ({ client, threadId, field, focused: new Set<string>() }),
    [client, threadId],
  )
  return <ThreadActionsContext value={value}>{children}</ThreadActionsContext>
}

/** The actions of the thread page around the caller. Null outside one. */
export function useThreadActions(): ThreadActions | null {
  return React.use(ThreadActionsContext)
}
