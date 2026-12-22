// The bytes of the uploads, in the data folder under attachments/<id>
// (interactive session spec 4.3, 5.5). One store serves every upload of the
// service process, so its counter of reserved bytes sees every upload in
// flight. The name from the browser never names a file on the host.

import { imageTypeOf, MAGIC_BYTES, sniff } from "@jrnxf/agents/chat/server"
import { randomUUID } from "node:crypto"
import { mkdir, open, readdir, rename, rm } from "node:fs/promises"
import { join } from "node:path"

import {
  insertAttachment,
  unsentBytes,
  type AttachmentRecord,
} from "../db/attachments"
import { readDisk } from "../disk"
import { attachmentLimits, formatBytes } from "./limits"

import type { Db } from "../db/pool"

const GIB = 1024 ** 3

/** Why the store refused an upload, with the HTTP status of the answer. */
export class UploadError extends Error {
  constructor(
    readonly status: 400 | 413 | 422 | 507,
    message: string,
  ) {
    super(message)
    this.name = "UploadError"
  }
}

export type UploadInput = {
  /** The name from the browser. Only the UI shows it. */
  name: string
  /** The Content-Length of the request, which the store reserves. */
  length: number
  body: ReadableStream<Uint8Array>
  /**
   * Refuses an image over `attachmentLimits.imagePixels` on a side, the
   * limit of the API. Default true. A file that an agent shows to the owner
   * never goes to the model, so it skips this.
   */
  pixelLimit?: boolean
}

export type AttachmentStore = {
  /**
   * Stores one upload and writes its row. Throws UploadError for a refused
   * upload: no file and no row stays.
   */
  upload(input: UploadInput): Promise<AttachmentRecord>
  /** The file of an attachment on the host. */
  file(id: string): Bun.BunFile
  /** The bytes of an attachment, or null when its file is gone. */
  read(id: string): Promise<Uint8Array | null>
  /** Deletes the files of these attachments. A missing file is no error. */
  remove(ids: readonly string[]): Promise<void>
  /** The ids of the stored files, without the uploads in flight. */
  storedIds(): Promise<string[]>
  /** Deletes the temporary files of no upload in flight. Returns the count. */
  clearTemps(): Promise<number>
}

export type StoreDeps = {
  db: Db
  /** The data folder of the service. The store uses attachments/ in it. */
  dataDir: string
  /** `config.sandbox.minFreeDiskGb`: the free disk that an upload keeps. */
  minFreeDiskGb: number
  /** For tests. The default is the limit of spec 8. */
  pendingBytes?: number
  /** For tests. The default reads the disk of the folder. */
  readDisk?: typeof readDisk
}

// Writes the body to `temp` with a cap of `length`, and stops at the limit
// of an image when its first bytes show one (spec 8).
async function writeBody(
  body: ReadableStream<Uint8Array>,
  temp: string,
  length: number,
): Promise<{ sha256: string; image: boolean }> {
  const hasher = new Bun.CryptoHasher("sha256")
  const handle = await open(temp, "wx", 0o600)
  let count = 0
  let head: Uint8Array = new Uint8Array(0)
  let image: boolean | null = null
  try {
    for await (const chunk of body) {
      count += chunk.byteLength
      if (count > length) {
        throw new UploadError(
          400,
          "The body is longer than its Content-Length.",
        )
      }
      if (image === null) {
        head = concat(head, chunk.subarray(0, MAGIC_BYTES - head.byteLength))
        if (head.byteLength >= MAGIC_BYTES || count === length) {
          image = imageTypeOf(head) !== null
          if (image && length > attachmentLimits.imageBytes) {
            throw new UploadError(
              413,
              tooLarge("An image", attachmentLimits.imageBytes),
            )
          }
        }
      }
      hasher.update(chunk)
      await handle.write(chunk)
    }
  } finally {
    await handle.close()
  }
  if (count < length) {
    throw new UploadError(400, "The body is shorter than its Content-Length.")
  }
  return { sha256: hasher.digest("hex"), image: image === true }
}

export function createAttachmentStore(deps: StoreDeps): AttachmentStore {
  const { db } = deps
  const dir = join(deps.dataDir, "attachments")
  const tempDir = join(dir, "tmp")
  const pendingBytes = deps.pendingBytes ?? attachmentLimits.pendingBytes
  const minFreeBytes = deps.minFreeDiskGb * GIB
  const diskOf = deps.readDisk ?? readDisk
  let made: Promise<void> | null = null
  // The bytes of the uploads in flight, from the reservation to the row.
  let reserved = 0
  // The ids of the uploads in flight. The sweep leaves their files alone.
  const inFlight = new Set<string>()
  // One reservation at a time, so two uploads never pass a check of the
  // same free space.
  let queue: Promise<unknown> = Promise.resolve()

  function folders(): Promise<void> {
    made ??= mkdir(tempDir, { recursive: true, mode: 0o700 }).then(
      () => undefined,
      (error: unknown) => {
        made = null
        throw error
      },
    )
    return made
  }

  function serial<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work)
    queue = next.catch(() => undefined)
    return next
  }

  // Reserves the Content-Length before the route reads the body (spec 4.3).
  function reserve(length: number): Promise<void> {
    return serial(async () => {
      const unsent = await unsentBytes(db)
      if (unsent + reserved + length > pendingBytes) {
        throw new UploadError(
          507,
          `The unsent uploads would pass ${formatBytes(pendingBytes)}. Send or remove some first.`,
        )
      }
      const disk = await diskOf(dir)
      if (disk !== null && disk.freeBytes - reserved - length < minFreeBytes) {
        throw new UploadError(
          507,
          `The disk of the service would fall under ${deps.minFreeDiskGb} GB free (SANDBOX_MIN_FREE_DISK_GB).`,
        )
      }
      reserved += length
    })
  }

  async function upload(input: UploadInput): Promise<AttachmentRecord> {
    const { length } = input
    if (length > attachmentLimits.fileBytes) {
      throw new UploadError(413, tooLarge("A file", attachmentLimits.fileBytes))
    }
    await folders()
    await reserve(length)
    const id = randomUUID()
    const temp = join(tempDir, id)
    const final = join(dir, id)
    inFlight.add(id)
    try {
      const { sha256, image } = await writeBody(input.body, temp, length)
      const sniffed = image
        ? sniff(await Bun.file(temp).bytes())
        : ({ kind: "file" } as const)
      if (
        sniffed.kind === "image" &&
        input.pixelLimit !== false &&
        Math.max(sniffed.width, sniffed.height) > attachmentLimits.imagePixels
      ) {
        throw new UploadError(
          422,
          `An image can be at most ${attachmentLimits.imagePixels} px on each side. This one is ${sniffed.width} x ${sniffed.height} px.`,
        )
      }
      await rename(temp, final)
      try {
        return await insertAttachment(db, {
          id,
          name: input.name,
          kind: sniffed.kind,
          mediaType: sniffed.kind === "image" ? sniffed.mediaType : null,
          bytes: length,
          width: sniffed.kind === "image" ? sniffed.width : null,
          height: sniffed.kind === "image" ? sniffed.height : null,
          sha256,
        })
      } catch (error) {
        await rm(final, { force: true })
        throw error
      }
    } finally {
      // The release waits for a check in flight. That check may have read
      // the unsent total before this row, so it must still see the bytes
      // in `reserved`.
      await serial(async () => {
        reserved -= length
      })
      inFlight.delete(id)
      await rm(temp, { force: true })
    }
  }

  return {
    upload,

    file(id) {
      return Bun.file(join(dir, id))
    },

    async read(id) {
      const file = Bun.file(join(dir, id))
      if (!(await file.exists())) return null
      return file.bytes()
    },

    async remove(ids) {
      for (const id of ids) await rm(join(dir, id), { force: true })
    },

    async storedIds() {
      const names = await readdir(dir).catch(missingAsEmpty)
      return names.filter((name) => name !== "tmp" && !inFlight.has(name))
    },

    async clearTemps() {
      const names = await readdir(tempDir).catch(missingAsEmpty)
      const left = names.filter((name) => !inFlight.has(name))
      for (const name of left) await rm(join(tempDir, name), { force: true })
      return left.length
    },
  }
}

function tooLarge(what: string, limit: number): string {
  return `${what} can be at most ${formatBytes(limit)}.`
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const joined = new Uint8Array(a.byteLength + b.byteLength)
  joined.set(a)
  joined.set(b, a.byteLength)
  return joined
}

function missingAsEmpty(error: unknown): string[] {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
  throw error
}
