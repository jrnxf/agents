// The bytes of the attachments of the runner (runner issue 09, spec 5.9).
// Each file is `attachments/<hash>` of the data folder, named by the
// lowercase hex SHA-256 of its bytes, with mode 0600. This module reads and
// writes only that folder. A name from the app never names a file: an
// upload goes to a temp file with a random name, then to its hash.
import {
  imageTypeOf,
  MAGIC_BYTES,
  sniff,
  type ImageType,
} from "@jrnxf/agents/chat/server"
import { randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { open, readdir, rename, rm, type FileHandle } from "node:fs/promises"
import { join } from "node:path"

import { attachmentLimits, MIB, nameIsValid } from "./limits"

import type { AttachmentRef } from "@jrnxf/agents/chat/protocol"

import type { AttachmentRow, AttachmentRows } from "../store/attachments"

/** The folder of the bytes, in the data folder. */
export const ATTACHMENTS_FOLDER = "attachments"

/** The id of an attachment: 64 lowercase hex characters. */
const ID = /^[0-9a-f]{64}$/

/** The start of the name of a temp file. No id starts with a dot. */
const TEMP_PREFIX = ".upload-"

export function isAttachmentId(id: string): boolean {
  return ID.test(id)
}

/** Why the store refused bytes. It kept no file and no row of them. */
export type RefusedCode =
  | "name_invalid"
  | "body_invalid"
  | "file_too_large"
  | "image_too_large"
  | "hash_mismatch"

export class AttachmentRefused extends Error {
  constructor(
    readonly code: RefusedCode,
    message: string,
  ) {
    super(message)
    this.name = "AttachmentRefused"
  }
}

/** The upload answer: the reference, with what the bytes showed. */
export type StoredAttachment = AttachmentRef & {
  mediaType?: string
  width?: number
  height?: number
}

export type PutOptions = {
  /**
   * The hash that the bytes must have. Bytes with another hash are refused,
   * and the store writes nothing (hub copy issue 10).
   */
  expect?: string
  /** The `Content-Length` of the upload. The body must have this length. */
  length?: number
}

export type OpenedAttachment = { row: AttachmentRow; file: Bun.BunFile }

export type AttachmentStore = {
  /**
   * Stores bytes. It streams the body to a temp file and hashes it as it
   * reads, so it never holds a whole file. Throws `AttachmentRefused` for
   * bytes over a limit, for a body that does not fit its length, and for a
   * hash that is not `expect`: no file and no row of them stays. The same
   * bytes give the same id, and keep one file.
   */
  put(
    body: ReadableStream<Uint8Array> | Uint8Array,
    name: string,
    options?: PutOptions,
  ): Promise<StoredAttachment>
  /** The row and the file of an id, or null for an unknown id. */
  open(id: string): Promise<OpenedAttachment | null>
  /** Holds a file for an owner: a thread, or `hub` (spec 5.9, the sweep). */
  hold(owner: string, id: string): void
  release(owner: string, id: string): void
  /**
   * Removes each file and row that no owner holds and whose last upload is
   * older than 24h, then each file that has no row. Gives the count of the
   * files it removed.
   */
  sweep(now: number): Promise<number>
}

export type AttachmentStoreOptions = {
  /** The data folder of the runner. The store uses `attachments/` in it. */
  folder: string
  rows: AttachmentRows
  /** The clock of the rows, in ms. */
  now?: () => number
}

function refused(code: RefusedCode, message: string): AttachmentRefused {
  return new AttachmentRefused(code, message)
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength)
  out.set(a)
  out.set(b, a.byteLength)
  return out
}

async function* chunksOf(
  body: ReadableStream<Uint8Array> | Uint8Array,
): AsyncIterable<Uint8Array> {
  if (body instanceof Uint8Array) {
    yield body
    return
  }
  yield* body
}

/** Writes each byte of `chunk`: one write can take fewer than it gets. */
async function writeAll(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(
      chunk,
      offset,
      chunk.byteLength - offset,
    )
    offset += bytesWritten
  }
}

/**
 * Writes the body to `temp` with mode 0600, and hashes it as it reads. It
 * stops at the limit of a file, and at the limit of an image once the first
 * bytes show one, before it writes the chunk that passes the limit.
 */
async function writeBody(
  body: AsyncIterable<Uint8Array>,
  temp: string,
  length: number | undefined,
): Promise<{ hash: string; bytes: number; image: boolean }> {
  const hasher = new Bun.CryptoHasher("sha256")
  const handle = await open(temp, "wx", 0o600)
  let count = 0
  let head: Uint8Array = new Uint8Array(0)
  let type: ImageType | null | undefined
  try {
    for await (const chunk of body) {
      count += chunk.byteLength
      if (length !== undefined && count > length) {
        throw refused(
          "body_invalid",
          "The body is longer than its Content-Length.",
        )
      }
      if (count > attachmentLimits.fileBytes) {
        throw refused(
          "file_too_large",
          `A file can be at most ${attachmentLimits.fileBytes / MIB} MiB.`,
        )
      }
      if (type === undefined) {
        head = concat(head, chunk.subarray(0, MAGIC_BYTES - head.byteLength))
        if (head.byteLength >= MAGIC_BYTES || count === length) {
          type = imageTypeOf(head)
        }
      }
      if (
        type != null &&
        Math.max(count, length ?? 0) > attachmentLimits.imageBytes
      ) {
        throw refused(
          "image_too_large",
          `An image can be at most ${attachmentLimits.imageBytes / MIB} MiB.`,
        )
      }
      hasher.update(chunk)
      await writeAll(handle, chunk)
    }
    // The bytes reach the disk before the rename gives them their hash, so
    // a crash never leaves a short file under a hash.
    await handle.datasync()
  } finally {
    await handle.close()
  }
  if (length !== undefined && count < length) {
    throw refused(
      "body_invalid",
      "The body is shorter than its Content-Length.",
    )
  }
  type ??= imageTypeOf(head)
  return { hash: hasher.digest("hex"), bytes: count, image: type !== null }
}

function referenceOf(row: AttachmentRow, name: string): StoredAttachment {
  return {
    id: row.id,
    name,
    kind: row.kind,
    bytes: row.bytes,
    ...(row.mediaType === null ? {} : { mediaType: row.mediaType }),
    ...(row.width === null ? {} : { width: row.width }),
    ...(row.height === null ? {} : { height: row.height }),
  }
}

export function makeAttachmentStore(
  options: AttachmentStoreOptions,
): AttachmentStore {
  const { rows } = options
  const now = options.now ?? Date.now
  const dir = join(options.folder, ATTACHMENTS_FOLDER)
  /** The temp files of the uploads in flight. The sweep keeps them. */
  const inFlight = new Set<string>()
  // The end of a put (the rename and the row) and the sweep run one at a
  // time, so the sweep never removes the file of a row that a put wrote.
  let last: Promise<unknown> = Promise.resolve()
  let made = false

  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(work, work)
    last = result.catch(() => undefined)
    return result
  }

  function folder(): string {
    if (!made) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      made = true
    }
    return dir
  }

  async function put(
    body: ReadableStream<Uint8Array> | Uint8Array,
    name: string,
    { expect, length }: PutOptions = {},
  ): Promise<StoredAttachment> {
    if (!nameIsValid(name)) {
      throw refused(
        "name_invalid",
        `A name has 1 to ${attachmentLimits.nameLength} characters, with no "/" and no control character, line separator or bidi control.`,
      )
    }
    if (length !== undefined && length > attachmentLimits.fileBytes) {
      throw refused(
        "file_too_large",
        `A file can be at most ${attachmentLimits.fileBytes / MIB} MiB.`,
      )
    }
    if (length === 0) throw refused("body_invalid", "The file is empty.")
    const temp = join(folder(), `${TEMP_PREFIX}${randomUUID()}`)
    inFlight.add(temp)
    try {
      const written = await writeBody(chunksOf(body), temp, length)
      if (written.bytes === 0)
        throw refused("body_invalid", "The file is empty.")
      if (expect !== undefined && written.hash !== expect) {
        throw refused(
          "hash_mismatch",
          "The bytes do not have the hash that the sender named.",
        )
      }
      // Only bytes with the first bytes of an image are read back, and the
      // write kept them under the limit of an image. A JPEG can hold its
      // size after large segments, so the sniff reads the whole image.
      const sniffed = written.image
        ? sniff(await Bun.file(temp).bytes())
        : ({ kind: "file" } as const)
      return await exclusive(async () => {
        const final = join(dir, written.hash)
        const known = rows.get(written.hash)
        // A known hash keeps its file. A row whose file went, or whose file
        // has a size that is not its own, gets these bytes in its place.
        const stored = Bun.file(final)
        if (
          known === null ||
          !(await stored.exists()) ||
          stored.size !== known.bytes
        ) {
          await rename(temp, final)
        }
        const row = rows.add(
          {
            id: written.hash,
            kind: sniffed.kind,
            mediaType: sniffed.kind === "image" ? sniffed.mediaType : null,
            bytes: written.bytes,
            width: sniffed.kind === "image" ? sniffed.width : null,
            height: sniffed.kind === "image" ? sniffed.height : null,
            name,
          },
          now(),
        )
        return referenceOf(row, name)
      })
    } finally {
      inFlight.delete(temp)
      await rm(temp, { force: true })
    }
  }

  return {
    put,

    async open(id) {
      if (!isAttachmentId(id)) return null
      const row = rows.get(id)
      if (row === null) return null
      const file = Bun.file(join(dir, id))
      if (!(await file.exists())) return null
      return { row, file }
    },

    hold: (owner, id) => rows.hold(owner, id),
    release: (owner, id) => rows.release(owner, id),

    sweep(at) {
      return exclusive(async () => {
        const before = at - attachmentLimits.unsentMs
        let removed = 0
        for (const id of rows.unheld(before)) {
          if (!rows.remove(id, before)) continue
          await rm(join(dir, id), { force: true })
          removed += 1
        }
        // A crash between the rename and the row leaves a file with no row,
        // and a crash during an upload leaves its temp file.
        let names: string[]
        try {
          names = await readdir(dir)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return removed
          throw error
        }
        const known = rows.ids()
        for (const name of names) {
          const path = join(dir, name)
          const stale = name.startsWith(TEMP_PREFIX)
            ? !inFlight.has(path)
            : isAttachmentId(name) && !known.has(name)
          if (!stale) continue
          await rm(path, { force: true })
          removed += 1
        }
        return removed
      })
    },
  }
}
