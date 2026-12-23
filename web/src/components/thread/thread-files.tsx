// The files of a message in a thread (hub copy issue 11). The bytes come
// from the source of the thread with its credential, so an image shows from
// an object URL: an <img> cannot send the header. A file that the hub names
// and that the Mac has not sent yet says so, with its name from the entry.

import { REFUSAL } from "@jrnxf/agents/chat/protocol"
import { queryOptions, useQuery } from "@tanstack/react-query"
import * as React from "react"

import { useThreadActions } from "./thread-actions"
import { ProtocolError } from "@/api/protocol-client"
import { MessageAttachments } from "@/components/ai/message"
import { SentAttachment } from "@/components/chat/transcript"

import type { AttachmentRef } from "@jrnxf/agents/chat/protocol"

import type { AttachmentFile, ProtocolClient } from "@/api/protocol-client"

/** The line of a file that is still on the Mac (hub copy spec 5.10). */
export const PENDING_NOTE = "On the Mac. Not copied yet."

/**
 * How the read of a file stays fresh. The id names the bytes (a hash), so
 * held bytes never change: "static" keeps them for good. A pending file comes
 * when the Mac sends it, and no event tells the device, so the read asks
 * again. It waits as the sender of the Mac does (runner `FILE_RETRY`): 1s,
 * doubled after each answer or fault, up to 60s. A tab in the background
 * does not ask.
 */
export const FILE_POLL = { firstMs: 1000, maxMs: 60_000 } as const

// The part of a query that the two rules read. On a fault the query keeps
// its last data, so the fault itself must stop or slow the poll.
type FileQuery = {
  state: {
    data?: AttachmentFile | undefined
    dataUpdateCount: number
    error: Error | null
    errorUpdateCount: number
  }
}

function fileStaleTime(query: FileQuery): number | "static" {
  return query.state.data?.state === "held" ? "static" : 0
}

/** A fault that no later read can change: the sign-in, or no such file. */
function isFinal(error: Error | null): boolean {
  if (!(error instanceof ProtocolError)) return false
  return (
    error.status === 401 ||
    error.status === 403 ||
    error.code === REFUSAL.attachmentUnknown
  )
}

export function filePollMs(query: FileQuery): number | false {
  const { data, dataUpdateCount, error, errorUpdateCount } = query.state
  if (data?.state !== "pending" || isFinal(error)) return false
  const answers = dataUpdateCount + errorUpdateCount
  return Math.min(
    FILE_POLL.maxMs,
    FILE_POLL.firstMs * 2 ** Math.max(0, answers - 1),
  )
}

export function ThreadFiles({ files }: { files: readonly AttachmentRef[] }) {
  return (
    <MessageAttachments data-slot="thread-files" className="self-end">
      {files.map((file) => (
        <ThreadFile key={file.id} file={file} />
      ))}
    </MessageAttachments>
  )
}

/** The read of one file of a thread, from its source. */
export function fileQueryOptions(
  client: ProtocolClient | null,
  threadId: string | null,
  file: AttachmentRef,
) {
  return queryOptions({
    queryKey: ["protocol", "file", threadId, file.id] as const,
    queryFn: ({ signal }) => {
      if (client === null) throw new Error("No source.")
      return client.attachmentFile(file.id, file.kind === "image", signal)
    },
    enabled: client !== null,
    staleTime: fileStaleTime,
    refetchInterval: filePollMs,
    retry: false,
  })
}

function ThreadFile({ file }: { file: AttachmentRef }) {
  const actions = useThreadActions()
  const query = useQuery(
    fileQueryOptions(actions?.client ?? null, actions?.threadId ?? null, file),
  )
  return <ThreadFileView file={file} found={query.data ?? null} />
}

/** One file, from what the read found: null while it reads or on a fault. */
export function ThreadFileView({
  file,
  found,
}: {
  file: AttachmentRef
  found: AttachmentFile | null
}) {
  const blob = found?.state === "held" ? found.blob : null
  const [url, setUrl] = React.useState<string | null>(null)
  React.useEffect(() => {
    if (blob === null) return
    const next = URL.createObjectURL(blob)
    // oxlint-disable-next-line react/set-state-in-effect -- an object URL is a resource of the browser: the effect makes it and frees it as a pair, also when StrictMode runs the effect twice
    setUrl(next)
    return () => {
      URL.revokeObjectURL(next)
      setUrl(null)
    }
  }, [blob])
  const pending = found?.state === "pending"
  return (
    <SentAttachment
      file={{
        id: file.id,
        name: file.name,
        kind: file.kind,
        bytes: file.bytes,
        ...(url === null ? {} : { preview: url }),
      }}
      parts={pending ? { url: () => null } : undefined}
      // The second line of the chip, so it shows with no hover.
      {...(pending ? { detail: PENDING_NOTE } : {})}
    />
  )
}
