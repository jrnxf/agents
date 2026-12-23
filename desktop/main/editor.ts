// listEditors() and openInEditor() of the preload: "Open in" of the thread
// view (desktop shell issue 17). It opens the folder of a thread, or one
// file in it, in an editor that the owner installed, or shows it in Finder.
//
// The window gives only the id of the thread and a path. The folder comes
// from the runner of this Mac, on its socket, so a thread of another runner
// or a copy from the hub opens nothing. The real path of the file must stay
// inside the work tree of that folder, so a `..` part, an absolute path
// elsewhere or a symbolic link out of it opens nothing.
//
// The editor URL comes from the table here, never from the window, so the
// rule of links.ts (only `https:` and `mailto:` from the window) stays.
// Finder only shows an item: `shell.openPath` would run the default app of
// a file (a `.command` file runs in Terminal) or start a folder that is an
// app bundle.

import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/agents/chat/protocol"
import { app, shell } from "electron"
import { lstat, realpath, stat } from "node:fs/promises"
import { request as httpRequest, type IncomingMessage } from "node:http"
import { dirname, isAbsolute, join, relative, sep } from "node:path"

import {
  type Editor,
  type OpenInEditorRequest,
  type OpenInEditorResult,
} from "../contract"
import { runnerSocket } from "./bridge"
import { type Feature } from "./feature"

/**
 * The apps of "Open in", in the order of the menu: the editors that Claude
 * Code desktop and Orca name, then Finder. Each editor opens a file at a
 * line with `<scheme>://file/<path>:<line>`, the form of the VS Code docs.
 */
const EDITORS = [
  { id: "vscode", scheme: "vscode" },
  { id: "vscode-insiders", scheme: "vscode-insiders" },
  { id: "cursor", scheme: "cursor" },
  { id: "zed", scheme: "zed" },
] as const

const FINDER = "finder"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_PATH = 4096
const MAX_LINE = 10_000_000
const CALL_TIMEOUT_MS = 5000
/** The thread list of a busy runner is large, but not this large. */
const MAX_ANSWER_BYTES = 32 * 1024 * 1024

type Refusal = { ok: false; code: string }

function refuse(code: string): Refusal {
  console.warn(`[editor] opened nothing: ${code}`)
  return { ok: false, code }
}

/** The app that opens a scheme, or null when none does. */
async function appOf(
  scheme: string,
): Promise<{ name: string; path: string; icon: string | null } | null> {
  try {
    const info = await app.getApplicationInfoForProtocol(`${scheme}://`)
    const icon = info.icon.isEmpty()
      ? null
      : info.icon.resize({ width: 32, height: 32 }).toDataURL()
    return { name: info.name, path: info.path, icon }
  } catch {
    return null
  }
}

/**
 * The installed editors, then Finder. Two schemes that one app opens show
 * once, under the name of that app: a VS Code fork may take `vscode://`.
 */
export async function listEditors(): Promise<Editor[]> {
  const found = await Promise.all(EDITORS.map((editor) => appOf(editor.scheme)))
  const seen = new Set<string>()
  const editors: Editor[] = []
  for (const [i, editor] of EDITORS.entries()) {
    const info = found[i]
    if (info === null || info === undefined || seen.has(info.path)) continue
    seen.add(info.path)
    editors.push({ id: editor.id, name: info.name, icon: info.icon })
  }
  editors.push({ id: FINDER, name: "Finder", icon: null })
  return editors
}

/** The request, or null when the window sent something else. */
function readRequest(raw: unknown): OpenInEditorRequest | null {
  if (typeof raw !== "object" || raw === null) return null
  const { thread, editor, path, line, base } = raw as Record<string, unknown>
  if (typeof thread !== "string" || !UUID.test(thread)) return null
  if (typeof editor !== "string") return null
  if (
    path !== undefined &&
    (typeof path !== "string" ||
      path === "" ||
      path.length > MAX_PATH ||
      path.includes("\0"))
  ) {
    return null
  }
  if (
    line !== undefined &&
    (typeof line !== "number" ||
      !Number.isInteger(line) ||
      line < 1 ||
      line > MAX_LINE)
  ) {
    return null
  }
  if (base !== undefined && base !== "top" && base !== "folder") return null
  return { thread, editor, path, line, base }
}

/** `GET /v1/threads` on the socket of the runner of this Mac. */
function runnerThreads(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      socketPath: runnerSocket(),
      method: "GET",
      path: "/v1/threads",
      headers: {
        [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
        accept: "application/json",
      },
      agent: false,
    })
    const timer = setTimeout(() => {
      request.destroy(new Error(`no answer in ${CALL_TIMEOUT_MS}ms`))
    }, CALL_TIMEOUT_MS)
    request.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    request.on("response", (answer: IncomingMessage) => {
      const chunks: Buffer[] = []
      let size = 0
      answer.on("data", (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_ANSWER_BYTES) {
          request.destroy(new Error("the answer is too large"))
          return
        }
        chunks.push(chunk)
      })
      answer.on("end", () => {
        clearTimeout(timer)
        if (answer.statusCode !== 200) {
          reject(new Error(`the runner answered ${answer.statusCode}`))
          return
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")))
        } catch (error) {
          reject(error)
        }
      })
    })
    request.end()
  })
}

/** The folder of a thread of the runner of this Mac, or a refusal code. */
async function folderOf(thread: string): Promise<string | Refusal> {
  let body: unknown
  try {
    body = await runnerThreads()
  } catch {
    return refuse("runner_unreachable")
  }
  const threads = (body as { threads?: unknown } | null)?.threads
  if (!Array.isArray(threads)) return refuse("runner_unreachable")
  const summary = (threads as unknown[]).find(
    (one) => (one as { id?: unknown } | null)?.id === thread,
  ) as { place?: { folder?: unknown } } | undefined
  if (summary === undefined) return refuse("thread_not_here")
  const folder = summary.place?.folder
  if (typeof folder !== "string" || !isAbsolute(folder)) {
    return refuse("no_folder")
  }
  return folder
}

/**
 * The top of the work tree of a folder: the first folder up from it that
 * holds a `.git` entry, as git finds it. The folder itself when none does.
 * It runs no git: a repository can set a program in its config.
 */
async function topOf(folder: string): Promise<string> {
  for (let dir = folder; ; dir = dirname(dir)) {
    try {
      await lstat(join(dir, ".git"))
      return dir
    } catch {
      // No `.git` here: one folder up.
    }
    if (dirname(dir) === dir) return folder
  }
}

/** True when `path` is `root` or inside it. Both are real paths. */
function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  )
}

/**
 * The editor URL of a real path. Each part is encoded, so a `#`, a `?` or a
 * `%` in a name stays part of the path and opens that file.
 */
export function editorUrl(
  scheme: string,
  path: string,
  options: { folder: boolean; line?: number },
): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/")
  const end = options.folder
    ? "/"
    : options.line === undefined
      ? ""
      : `:${options.line}`
  return `${scheme}://file${encoded}${end}`
}

export async function openInEditor(raw: unknown): Promise<OpenInEditorResult> {
  const request = readRequest(raw)
  if (request === null) return refuse("request_invalid")
  const editor = EDITORS.find((one) => one.id === request.editor)
  if (editor === undefined && request.editor !== FINDER) {
    return refuse("editor_unknown")
  }
  const folder = await folderOf(request.thread)
  if (typeof folder !== "string") return folder
  let realFolder: string
  try {
    realFolder = await realpath(folder)
    if (!(await stat(realFolder)).isDirectory()) return refuse("folder_gone")
  } catch {
    return refuse("folder_gone")
  }
  const top = await topOf(realFolder)
  let target = realFolder
  let isFolder = true
  if (request.path !== undefined) {
    const base = request.base === "top" ? top : realFolder
    const asked = isAbsolute(request.path)
      ? request.path
      : join(base, request.path)
    try {
      target = await realpath(asked)
      isFolder = (await stat(target)).isDirectory()
    } catch {
      return refuse("file_gone")
    }
    if (!inside(top, target)) return refuse("outside_the_folder")
  }
  if (editor === undefined) {
    shell.showItemInFolder(target)
    console.log("[editor] showed an item in Finder")
    return { ok: true }
  }
  if ((await appOf(editor.scheme)) === null) return refuse("editor_missing")
  const url = editorUrl(editor.scheme, target, {
    folder: isFolder,
    line: request.line,
  })
  try {
    await shell.openExternal(url)
  } catch {
    return refuse("editor_failed")
  }
  // The id of the editor only: a path names the owner's projects.
  console.log(
    `[editor] opened ${isFolder ? "a folder" : "a file"} in ${editor.id}`,
  )
  return { ok: true }
}

export const editorFeature: Feature = {
  name: "editor",
  handlers: {
    listEditors: () => listEditors(),
    openInEditor: (_context, request) => openInEditor(request),
  },
}
