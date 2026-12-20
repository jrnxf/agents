// The log of the thread that the thread view follows, for its slots. A slot
// reads the stream of the view here, so it opens no second stream.
import * as React from "react"

import type { ThreadLog } from "@jrnxf/agents/chat/client"

export const ThreadLogContext = React.createContext<ThreadLog | null>(null)

/** The log of the thread view around the caller. Null outside one. */
export function useThreadViewLog(): ThreadLog | null {
  return React.use(ThreadLogContext)
}
