// The copies of the attachments that a driver gets (runner issue 10, spec
// 5.9, "What the driver gets"). The agent reads, changes or removes its
// copy, and the stored file stays as it was (rule 8). Each copy is
// `threads/<thread>/files/<first 12 hex of the id>/<name>` of the data
// folder. `copyFile` with FICLONE clones the file on APFS, so a copy costs
// no space, and copies the bytes elsewhere.
//
// The runner reads only the stored file. `read` of a driver file reads the
// bytes from the store, never from the copy: the agent can replace its copy
// with a link to any file, or with a larger file.
import { constants } from "node:fs"
import { copyFile, lstat, mkdir, rm, rmdir } from "node:fs/promises"
import { extname, join } from "node:path"

import { isAttachmentId, type AttachmentStore } from "./store"

import type { AttachmentRef } from "@jrnxf/agents/chat/protocol"

import type { DriverFile } from "../queue/types"

/** The folder of the folders of the threads, in the data folder. */
export const THREADS_FOLDER = "threads"

/** The folder of the copies of one thread, in the folder of the thread. */
export const FILES_FOLDER = "files"

/** The longest name of a file on APFS and most other file systems, in bytes. */
const NAME_BYTES = 255

/** The longest extension that a cut of a long name keeps. */
const EXTENSION_BYTES = 32

const THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type AttachmentCopies = {
  /**
   * The folder of the copies of a thread. The Claude driver passes it in
   * `additionalDirectories`, so the agent reads a copy in each mode.
   */
  folder(thread: string): string
  /**
   * The copy of each file, in the order of the refs, with the media type of
   * each image. It makes the copy of an id and a name one time: a later
   * message with the same file gets the same copy, as the agent left it.
   * It throws when the store lost a file.
   */
  files(thread: string, refs: readonly AttachmentRef[]): Promise<DriverFile[]>
  /** Removes the copies of a thread (spec 5.9, "The sweep"). */
  remove(thread: string): Promise<void>
}

export type AttachmentCopiesOptions = {
  /** The data folder of the runner. */
  folder: string
  store: AttachmentStore
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8")
}

/**
 * The name of a copy. The upload takes up to 255 characters with no `/`
 * and no control character (`./limits.ts`), so a name never leaves its
 * folder. `.` and `..` name a folder, not a file. A name of over 255 bytes
 * loses the end of its stem and keeps its extension, so the file system
 * takes it.
 */
export function copyName(name: string): string {
  const safe = name === "." || name === ".." ? name.replaceAll(".", "_") : name
  if (byteLength(safe) <= NAME_BYTES) return safe
  const found = extname(safe)
  const extension = byteLength(found) <= EXTENSION_BYTES ? found : ""
  const stem = Array.from(safe.slice(0, safe.length - extension.length))
  while (stem.length > 0 && byteLength(stem.join("") + extension) > NAME_BYTES)
    stem.pop()
  return stem.join("") + extension
}

async function exists(path: string): Promise<boolean> {
  try {
    // A link counts: the copy is the agent's, whatever it made of it.
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

export function makeAttachmentCopies(
  options: AttachmentCopiesOptions,
): AttachmentCopies {
  const { store } = options

  function threadFolder(thread: string): string {
    // The thread names a folder: only a uuid does (protocol, `thread`).
    if (!THREAD.test(thread)) throw new Error(`"${thread}" is not a thread id.`)
    return join(options.folder, THREADS_FOLDER, thread)
  }

  function folder(thread: string): string {
    return join(threadFolder(thread), FILES_FOLDER)
  }

  async function copyOf(
    thread: string,
    ref: AttachmentRef,
  ): Promise<DriverFile> {
    if (!isAttachmentId(ref.id))
      throw new Error("An attachment id is not a hash.")
    const opened = await store.open(ref.id)
    if (opened === null) {
      throw new Error(`The file ${ref.name} is gone from the runner.`)
    }
    const { row, file } = opened
    const source = file.name
    if (source === undefined) throw new Error("The stored file has no path.")
    const dir = join(folder(thread), ref.id.slice(0, 12))
    const path = join(dir, copyName(ref.name))
    await mkdir(dir, { recursive: true, mode: 0o700 })
    if (!(await exists(path))) {
      try {
        // EXCL: a copy that came first stays. FICLONE: a clone on APFS,
        // and a plain copy where the file system has no clone.
        await copyFile(
          source,
          path,
          constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
        )
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      }
    }
    return {
      id: row.id,
      name: ref.name,
      kind: row.kind,
      bytes: row.bytes,
      path,
      ...(row.mediaType === null ? {} : { mediaType: row.mediaType }),
      ...(row.width === null ? {} : { width: row.width }),
      ...(row.height === null ? {} : { height: row.height }),
      // The size goes first, so a stored file that changed is never read.
      read: async () => {
        const stored = Bun.file(source)
        if (stored.size !== row.bytes) return null
        const bytes = await stored.bytes()
        return bytes.byteLength === row.bytes ? bytes : null
      },
    }
  }

  return {
    folder,
    async files(thread, refs) {
      const files: DriverFile[] = []
      for (const ref of refs) files.push(await copyOf(thread, ref))
      return files
    },
    async remove(thread) {
      const own = threadFolder(thread)
      // `rm` removes a link, never the file or folder that it names.
      await rm(join(own, FILES_FOLDER), { recursive: true, force: true })
      // The folder of the thread goes when nothing else is in it.
      await rmdir(own).catch(() => undefined)
    },
  }
}
