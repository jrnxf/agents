// Agent HTML (desktop shell spec, section 5.3, and issue 02, item 10). The
// HTML of an agent is not trusted: it renders only in a sandboxed frame with
// no `allow-same-origin` and no `allow-scripts`, so it has an opaque origin
// and cannot call the runner. The HTML comes through the bridge and goes to
// the frame as `srcdoc`. The frame never gets a runner URL as `src`: the
// bridge and the navigation lock of the shell refuse that load.
//
// The real runner serves no attachment yet (runner issue 08), so no screen
// uses this part until it does.

import {
  BRIDGE_PATH,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/agents/chat/protocol"
import { useQuery } from "@tanstack/react-query"

import { AGENT_FRAME_SANDBOX } from "../../../desktop/contract"
import { keys } from "@/api/keys"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

import type React from "react"

async function fetchHtml(path: string, signal: AbortSignal): Promise<string> {
  const answer = await fetch(`${BRIDGE_PATH}${path}`, {
    headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) },
    signal,
  })
  if (!answer.ok) throw new Error(`The runner answered ${answer.status}.`)
  return answer.text()
}

/**
 * One page of agent HTML. `path` is a path of the runner, such as
 * `/v1/attachments/<id>`. `className` sizes the frame: the frame cannot
 * measure its page, as no script runs in it.
 */
export function AgentHtml({
  path,
  title,
  className,
}: {
  path: string
  /** The name of the frame, for a screen reader. */
  title: string
  className?: string
}): React.ReactElement {
  const html = useQuery({
    queryKey: keys.agentHtml(path),
    queryFn: ({ signal }) => fetchHtml(path, signal),
    staleTime: Infinity,
  })
  const size = cn("h-96 w-full", className)
  if (html.isPending) return <Skeleton className={size} />
  if (html.isError) {
    return (
      <div
        className={cn(
          size,
          "flex items-center justify-center rounded-md border text-sm text-muted-foreground",
        )}
      >
        The page did not load.
      </div>
    )
  }
  return (
    <iframe
      className={cn(size, "rounded-md border bg-background")}
      sandbox={AGENT_FRAME_SANDBOX}
      srcDoc={html.data}
      title={title}
    />
  )
}
