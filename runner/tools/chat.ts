// chat.show on the runner (runner spec 5.10, issue 11): the agent shows a
// file of the folder of its thread to the owner. The runner stores the file
// with the limits of an upload, and writes a `chat.show` entry with its
// reference at the tool call. The model gets one line back, never the bytes.
//
// The model picks the path, so the tool reads only a plain file whose real
// path is inside a folder of the thread:
// 1. The folder and the path go through `realpath`, so `../`, an absolute
//    path, a link and a link to a folder all end at the real file. A real
//    path outside each folder is refused.
// 2. The open of that real path takes `O_NOFOLLOW` (a link there now fails)
//    and `O_NONBLOCK` (a FIFO does not hang the open).
// 3. The open file must be a plain file with one link: a hard link can name
//    a file of another folder, and a FIFO or a device is not a file.
// 4. After the open, `realpath` runs again. Its result must be inside the
//    folder and must be the file that is open (the same device and inode).
//    So a folder of the path swapped for a link between the first check and
//    the open cannot win: the open file is not the file inside the folder.
// The bytes come from the open file only, never from the path again.

import { constants } from "node:fs"
import { open, realpath, stat, type FileHandle } from "node:fs/promises"
import { basename, isAbsolute, resolve, sep } from "node:path"
import { z } from "zod"

import { attachmentLimits, MIB } from "../attachments/limits"
import { AttachmentRefused } from "../attachments/store"
import { defineTool, fail, ok, type ThreadTool } from "./tool"

import type { ChatShowEvent } from "@jrnxf/agents/chat/protocol"

/** The longest caption, in characters, as on the host. */
export const CAPTION_LENGTH = 200

export const OUTSIDE = "The file is outside the folder of this thread."
const NO_FOLDER =
  "This thread has no folder, so it can show no file. Start a thread in a folder to show a file."
export const NOT_A_FILE =
  "The path names no file: it is a folder or a special file."
const HARD_LINK =
  "The file has more than one hard link, so it may be a file of another folder. Copy it into the folder of this thread, then show the copy."
const NO_SUCH = "No file is at this path."

/** The chunk of one read of the file. */
const CHUNK = 256 * 1024

const input = z.object({
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine((path) => !path.includes("\0"), "A path has no NUL character.")
    .describe(
      "The file to show: a path inside the folder of this thread, relative to that folder or absolute.",
    ),
  caption: z
    .string()
    .trim()
    .min(1)
    .max(CAPTION_LENGTH)
    .optional()
    .describe("One line that the owner reads under the file."),
})

/** Whether `path` is a real path strictly inside the real folder `root`. */
function inside(root: string, path: string): boolean {
  const base = root.endsWith(sep) ? root : root + sep
  return path.startsWith(base) && path.length > base.length
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code
}

/** The real path of `path`, or null when no file is there. */
async function realOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch (error) {
    const code = codeOf(error)
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return null
    throw error
  }
}

/** The real folders of the thread that exist. */
async function realFolders(folders: readonly string[]): Promise<string[]> {
  const real: string[] = []
  for (const folder of folders) {
    if (!isAbsolute(folder)) continue
    const path = await realOrNull(folder)
    if (path !== null) real.push(path)
  }
  return real
}

type Opened =
  | { ok: true; handle: FileHandle; real: string; size: number }
  | { ok: false; message: string }

/**
 * Opens the file at `path` when its real path is inside one of `roots`,
 * with the checks of the head of this file. The caller closes the handle.
 */
async function openInside(
  roots: readonly string[],
  path: string,
): Promise<Opened> {
  const [first] = roots
  if (first === undefined) return { ok: false, message: NO_FOLDER }
  // A relative path starts at the folder of the place, where the agent works.
  const real = await realOrNull(resolve(first, path))
  if (real === null) return { ok: false, message: NO_SUCH }
  const root = roots.find((one) => inside(one, real))
  if (root === undefined) return { ok: false, message: OUTSIDE }
  let handle: FileHandle
  try {
    handle = await open(
      real,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
  } catch (error) {
    const code = codeOf(error)
    // A link put in place of the file after the check.
    if (code === "ELOOP") return { ok: false, message: OUTSIDE }
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { ok: false, message: NO_SUCH }
    }
    if (code === "EACCES" || code === "EPERM") {
      return { ok: false, message: "The runner may not read this file." }
    }
    throw error
  }
  try {
    const opened = await handle.stat()
    if (!opened.isFile()) return closed(handle, NOT_A_FILE)
    if (opened.nlink !== 1) return closed(handle, HARD_LINK)
    // The second check, on the path as it is now that the file is open.
    const again = await realOrNull(real)
    if (again === null || !inside(root, again)) {
      return closed(handle, OUTSIDE)
    }
    const there = await stat(again)
    if (there.dev !== opened.dev || there.ino !== opened.ino) {
      return closed(handle, OUTSIDE)
    }
    return { ok: true, handle, real: again, size: opened.size }
  } catch (error) {
    await handle.close()
    throw error
  }
}

async function closed(handle: FileHandle, message: string): Promise<Opened> {
  await handle.close()
  return { ok: false, message }
}

/**
 * The bytes of the open file as a stream. It stops one byte past the limit
 * of a file, so the store refuses a file that grew after the check, and
 * never reads more.
 */
function streamOf(handle: FileHandle): ReadableStream<Uint8Array> {
  let read = 0
  const cap = attachmentLimits.fileBytes + 1
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const size = Math.min(CHUNK, cap - read)
      if (size <= 0) {
        controller.close()
        return
      }
      const buffer = new Uint8Array(size)
      const { bytesRead } = await handle.read(buffer, 0, size, null)
      if (bytesRead === 0) {
        controller.close()
        return
      }
      read += bytesRead
      controller.enqueue(buffer.subarray(0, bytesRead))
    },
  })
}

function tooLarge(size: number, name: string): string | null {
  if (size > attachmentLimits.fileBytes) {
    return `${name} was not shown: a file can be at most ${attachmentLimits.fileBytes / MIB} MiB.`
  }
  return null
}

export const chatShow = defineTool({
  name: "show",
  description: `Show a file of the folder of this thread to the owner in the chat. An image (PNG, JPEG, GIF or WebP, from its bytes) shows inline with the caption, and any other file as a download: an .html file shows as a page. Only the owner sees it: you get one line back, not the file. An image can be at most ${attachmentLimits.imageBytes / MIB} MiB, another file at most ${attachmentLimits.fileBytes / MIB} MiB.`,
  input,
  // The file goes only to the owner, on this Mac.
  changes: false,
  async handler({ path, caption }, { caller, runner, toolUseId }) {
    const roots = await realFolders(runner.shows.folders(caller.thread))
    const opened = await openInside(roots, path)
    if (!opened.ok) return fail(opened.message)
    const name = basename(opened.real)
    let stored
    try {
      const over = tooLarge(opened.size, name)
      if (over !== null) return fail(over)
      stored = await runner.shows.put(streamOf(opened.handle), name)
    } catch (error) {
      if (error instanceof AttachmentRefused) {
        return fail(`${name} was not shown: ${error.message}`)
      }
      throw error
    } finally {
      await opened.handle.close()
    }
    const event: ChatShowEvent = {
      type: "chat.show",
      // Claude Code always sends the id of the call. Another client may not:
      // the entry then has an id of its own, at no call.
      toolUseId: toolUseId ?? `show_${crypto.randomUUID()}`,
      file: {
        id: stored.id,
        name: stored.name,
        kind: stored.kind,
        bytes: stored.bytes,
      },
      caption: caption ?? null,
    }
    const recorded = await runner.shows.record(
      caller.thread,
      caller.turn,
      event,
    )
    if (!recorded) return fail("The calling turn ended.")
    return ok(`Shown to the owner: ${name}`)
  },
})

export const chatTools: readonly ThreadTool[] = [chatShow]
