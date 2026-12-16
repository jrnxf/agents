// The files of a message before its send (interactive session spec 5.5).
// The thread composer and the new thread composer both add files through it.
// It shrinks an image, checks the limits of one message, and uploads each
// file at once, so the send names only attachment ids.
import * as React from "react"

import {
  UploadRefused,
  attachmentKind,
  limitProblem,
  prepareUpload,
  uploadAttachment,
  type Sized,
} from "@/api/attachments"

import type { ApiAttachment } from "@platform/http/api-types"

/** One file of the message before the send. */
export type Upload = {
  key: string
  name: string
  kind: "image" | "file"
  bytes: number
  /** A preview of an image, an object URL. */
  url: string | null
  /** From 0 to 1. */
  progress: number
  attachment: ApiAttachment | null
  abort: AbortController
}

export function useUploads({
  chatFiles,
  imagesOnly,
  onRefusal,
}: {
  /** The files that the chat holds already, for the limits of a thread. */
  chatFiles: () => Sized[]
  /** The agent has no workspace, so it takes images only (spec 5.5). */
  imagesOnly: boolean
  /** Why a file did not join, or null when an add starts. */
  onRefusal: (reason: string | null) => void
}) {
  const [uploads, setUploads] = React.useState<Upload[]>([])
  // The list as it is now. A paste or a drop that comes while another one
  // shrinks its images checks the limits against this, not a stale render.
  const current = React.useRef<Upload[]>([])
  const change = React.useCallback((next: (all: Upload[]) => Upload[]) => {
    current.current = next(current.current)
    setUploads(current.current)
  }, [])
  // One batch of files at a time, in the order the owner added them.
  const adding = React.useRef<Promise<void>>(Promise.resolve())

  // The previews of the files live as long as the composer: a sent message
  // shows its images from them until the service has it. An upload stops
  // when the composer goes.
  const previews = React.useRef(new Set<string>())
  React.useEffect(() => {
    const urls = previews.current
    const list = current
    return () => {
      for (const u of list.current) u.abort.abort()
      for (const url of urls) URL.revokeObjectURL(url)
      urls.clear()
    }
  }, [])
  const release = React.useCallback((url: string | null | undefined) => {
    if (url === null || url === undefined) return
    URL.revokeObjectURL(url)
    previews.current.delete(url)
  }, [])

  async function addNow(files: File[]) {
    onRefusal(null)
    const chat = chatFiles()
    for (const file of files) {
      // What the message holds so far, the files on their way too.
      const message: Sized[] = current.current.map((u) => ({
        kind: u.kind,
        bytes: u.bytes,
      }))
      if (imagesOnly && attachmentKind(file.type) === "file") {
        // The service has no /work for such an agent.
        onRefusal(
          `${file.name}: this agent has no workspace, so it takes images only.`,
        )
        continue
      }
      const early = limitProblem(message, chat, {
        kind: attachmentKind(file.type),
        bytes: 0,
      })
      if (early !== null) {
        onRefusal(early)
        return
      }
      let prepared: Awaited<ReturnType<typeof prepareUpload>>
      try {
        prepared = await prepareUpload(file)
      } catch (reason) {
        onRefusal(
          reason instanceof UploadRefused
            ? reason.message
            : `${file.name} could not be read.`,
        )
        continue
      }
      const sized = { kind: prepared.kind, bytes: prepared.blob.size }
      const problem = limitProblem(message, chat, sized)
      if (problem !== null) {
        onRefusal(problem)
        return
      }
      const url =
        prepared.kind === "image" ? URL.createObjectURL(prepared.blob) : null
      if (url !== null) previews.current.add(url)
      const upload: Upload = {
        key: crypto.randomUUID(),
        name: prepared.name,
        kind: prepared.kind,
        bytes: prepared.blob.size,
        url,
        progress: 0,
        attachment: null,
        abort: new AbortController(),
      }
      change((all) => [...all, upload])
      const patch = (next: Partial<Upload>) =>
        change((all) =>
          all.map((u) => (u.key === upload.key ? { ...u, ...next } : u)),
        )
      uploadAttachment(
        prepared.blob,
        prepared.name,
        (progress) => patch({ progress }),
        upload.abort.signal,
      ).then(
        (attachment) => patch({ attachment, progress: 1 }),
        (reason: unknown) => {
          if (upload.abort.signal.aborted) return
          release(url)
          change((all) => all.filter((u) => u.key !== upload.key))
          onRefusal(
            `${prepared.name}: ${reason instanceof Error ? reason.message : "the upload failed."}`,
          )
        },
      )
    }
  }

  return {
    uploads,
    /** A file is still on its way, so the message cannot go yet. */
    uploading: uploads.some((u) => u.attachment === null),
    /** The attachment ids that the send names. */
    ids: uploads.flatMap((u) => (u.attachment ? [u.attachment.id] : [])),
    add(files: File[]) {
      if (files.length === 0) return
      adding.current = adding.current
        .then(() => addNow(files))
        .catch(() => onRefusal("The files could not be added."))
    },
    /** Takes a file out. An upload that no send names goes after 24 hours. */
    remove(upload: Upload) {
      upload.abort.abort()
      release(upload.url)
      change((all) => all.filter((u) => u.key !== upload.key))
    },
    /** Takes the sent files out of the message. Their previews stay. */
    take(sent: readonly Upload[]) {
      const keys = new Set(sent.map((u) => u.key))
      change((all) => all.filter((u) => !keys.has(u.key)))
    },
    /** Puts the files of a failed send back, before the files added since. */
    restore(sent: readonly Upload[]) {
      change((all) => [
        ...sent.filter((u) => !all.some((a) => a.key === u.key)),
        ...all,
      ])
    },
    /** Frees the preview of a sent image, once the service shows it. */
    release,
  }
}
