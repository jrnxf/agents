// The files of a message in a thread (hub copy issue 11). The bytes come
// from the source of the thread with its credential, so an image shows from
// an object URL: an <img> cannot send the header. A file that the hub names
// and that the Mac has not sent yet says so, with its name from the entry.

import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { useThreadActions } from "./thread-actions"
import { MessageAttachments } from "@/components/ai/message"
import { SentAttachment } from "@/components/chat/transcript"

import type { AttachmentRef } from "@jrnxf/agents/chat/protocol"

import type { AttachmentFile } from "@/api/protocol-client"

/** The line of a file that is still on the Mac (hub copy spec 5.10). */
export const PENDING_NOTE = "On the Mac. Not copied yet."

export function ThreadFiles({ files }: { files: readonly AttachmentRef[] }) {
  return (
    <MessageAttachments data-slot="thread-files" className="self-end">
      {files.map((file) => (
        <ThreadFile key={file.id} file={file} />
      ))}
    </MessageAttachments>
  )
}

function ThreadFile({ file }: { file: AttachmentRef }) {
  const actions = useThreadActions()
  const client = actions?.client ?? null
  const query = useQuery({
    // The id names the bytes (a hash), so an answer that holds them stays.
    queryKey: ["protocol", "file", actions?.threadId ?? null, file.id],
    queryFn: ({ signal }) => {
      if (client === null) throw new Error("No source.")
      return client.attachmentFile(file.id, file.kind === "image", signal)
    },
    enabled: client !== null,
    staleTime: Infinity,
    retry: false,
  })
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
