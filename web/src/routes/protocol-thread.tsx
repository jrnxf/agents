// The page of a thread of the protocol source (decision 5 of the thread
// screens: one route, `/threads/$threadId`). The thread route opens it when
// the protocol source holds the id, and the run page for any other id.
import { useSuspenseQuery } from "@tanstack/react-query"
import * as React from "react"

import { protocolClient, protocolInfoQuery } from "@/api/protocol-source"
import { ThreadView } from "@/components/thread/thread-view"

export function ProtocolThreadPage({ threadId }: { threadId: string }) {
  // The loader loaded the client, so this promise has settled.
  const client = React.use(protocolClient())
  const { data: info } = useSuspenseQuery(protocolInfoQuery)
  const source = React.useMemo(
    () => client?.thread(threadId) ?? null,
    [client, threadId],
  )
  if (source === null) {
    throw new Error("The protocol source has gone.")
  }
  return <ThreadView source={source} info={info} />
}
