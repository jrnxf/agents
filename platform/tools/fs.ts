// The file tools (M4 6.3, 6.5, D6): `fs.read`, `fs.search`, `fs.write` and
// `fs.edit`. The service never opens a path of the workspace: bytes move only
// through `Sandbox.readFile` and `writeFile`, the string work runs here, and
// ripgrep runs in the container.
//
// What the model can put right, such as a wrong path or a text that is not in
// a file, goes back to it as a `ToolError`. A failure of the sandbox fails
// the call.

import { posix } from "node:path"
import { z } from "zod"

import {
  defineTool,
  ReconcileError,
  ToolError,
  type ToolSandbox,
} from "../define"
import { inVolume, WORK } from "../sandbox/paths"
import { SandboxError } from "../sandbox/types"
import { diffResult } from "./diff"
import { cleanText, cutOutput, outputLimits } from "./output"
import { follow, logOf, REPO, sandboxOf, type FollowOptions } from "./sandbox"

export const fsLimits = {
  /** The time limit of one search. No data supports the value. */
  searchSec: 60,
  /**
   * The largest file that `fs.read` and `fs.edit` take: the whole file goes
   * to the memory of the service. No data supports the value.
   */
  maxFileBytes: 10 * 1024 * 1024,
} as const

const text = z
  .string()
  .refine((value) => !value.includes("\0"), "It holds a NUL character.")

const filePath = text
  .min(1)
  .describe(
    `The path of the file, under ${WORK}. A path that does not start with / starts at ${REPO}.`
  )

const encoder = new TextEncoder()
// Fatal, and with the byte order mark kept, so a text that goes back to the
// file has the same bytes.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

/**
 * The absolute path in the sandbox. A relative path starts at the clone, as a
 * command of `shell.run` does.
 */
function resolvePath(path: string): string {
  try {
    return inVolume(posix.resolve(REPO, path))
  } catch (error) {
    throw new ToolError((error as Error).message)
  }
}

/** True for a path that `resolvePath` refuses, so no call wrote to it. */
function isOutside(path: string): boolean {
  return !posix.resolve(REPO, path).startsWith(`${WORK}/`)
}

/** The text of a file, or undefined when it is not UTF-8 text. */
function textOf(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined
  try {
    return decoder.decode(bytes)
  } catch {
    return undefined
  }
}

/** The bytes of a file, or "too_large" for one over `maxBytes`. */
async function readBytes(
  sandbox: ToolSandbox,
  path: string,
  maxBytes: number = fsLimits.maxFileBytes
): Promise<Uint8Array | undefined | "too_large"> {
  try {
    return await sandbox.readFile(path, maxBytes)
  } catch (error) {
    if (error instanceof SandboxError && error.code === "too_large") {
      return "too_large"
    }
    throw error
  }
}

// The read of a reconcile. A sandbox that fails here fails the call, as it
// fails the handler, and no owner is asked (M4 6.5).
async function checkBytes(
  sandbox: ToolSandbox,
  path: string,
  maxBytes: number
): Promise<Uint8Array | undefined | "too_large"> {
  try {
    return await readBytes(sandbox, path, maxBytes)
  } catch (error) {
    throw new ReconcileError(
      error instanceof Error ? error.message : String(error)
    )
  }
}

async function readText(sandbox: ToolSandbox, path: string): Promise<string> {
  const bytes = await readBytes(sandbox, path)
  if (bytes === "too_large") {
    throw new ToolError(
      `${path} is larger than ${fsLimits.maxFileBytes} bytes, so this tool cannot read or change it. Use shell.run, such as with sed -n or tail.`
    )
  }
  if (bytes === undefined) {
    throw new ToolError(`${path} does not exist, or it is a folder.`)
  }
  const content = textOf(bytes)
  if (content === undefined) {
    throw new ToolError(
      `${path} is not UTF-8 text, so this tool cannot read or change it.`
    )
  }
  return content
}

async function writeText(
  sandbox: ToolSandbox,
  path: string,
  content: string
): Promise<void> {
  try {
    await sandbox.writeFile(path, encoder.encode(content))
  } catch (error) {
    if (error instanceof SandboxError && error.code === "bad_path") {
      throw new ToolError(error.message)
    }
    throw error
  }
}

// A line as `rg -n` and `sed` count it: only a line feed ends one.
function cleanLine(line: string): string {
  return cleanText(line.replace(/\r$/, "").replaceAll("\r", " "))
}

/** One argument for `sh`, as it is. */
function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

function searchCommand(
  pattern: string,
  path: string,
  target: "content" | "names"
): string {
  const args =
    target === "names"
      ? // A glob also takes what .gitignore names when it matches, so a
        // broad one would list every installed package.
        ["--files", `--glob=${quote(pattern)}`, "--glob='!node_modules'"]
      : [
          "--line-number",
          "--with-filename",
          "--no-heading",
          "--max-columns=500",
          "--max-columns-preview",
          `--regexp=${quote(pattern)}`,
        ]
  args.push("--color=never", "--sort=path", "--hidden", "--glob='!.git'")
  // With no path, rg searches the current folder and prints paths from it.
  if (path !== REPO) {
    const inRepo = path.startsWith(`${REPO}/`)
    args.push("--", quote(inRepo ? posix.relative(REPO, path) : path))
  }
  return `cd ${REPO} || exit\nrg ${args.join(" ")}`
}

type Texts = { oldString: string; newString: string }

const windows = (value: string) => value.replace(/\r?\n/g, "\r\n")

/**
 * The forms of the two texts that a file can hold: as the model gave them,
 * and with Windows line ends in a file that has them, as the model reads
 * lines with no carriage return. A file with only Windows line ends takes
 * that form first, so the new lines keep them.
 */
function formsOf(content: string, texts: Texts): Texts[] {
  if (!content.includes("\r\n")) return [texts]
  const converted = {
    oldString: windows(texts.oldString),
    newString: windows(texts.newString),
  }
  return /(?<!\r)\n/.test(content) ? [texts, converted] : [converted, texts]
}

/** Each place of the old text, also where two places overlap. */
function placesOf(content: string, forms: Texts[]) {
  const places = new Map<number, Texts>()
  for (const form of forms) {
    const part = form.oldString
    for (
      let at = content.indexOf(part);
      at !== -1;
      at = content.indexOf(part, at + 1)
    ) {
      if (!places.has(at)) places.set(at, form)
    }
  }
  return [...places].map(([at, form]) => ({ at, ...form }))
}

/**
 * What a file says about an edit (M4 6.5). The old text does not count where
 * it is a part of the new text, as after an edit that adds a line: else an
 * edit that took effect would run again.
 */
function editState(
  content: string,
  texts: Texts
): "not_applied" | "done" | "unknown" {
  const forms = formsOf(content, texts)
  const partOfNew = (at: number, length: number) =>
    forms.some(
      ({ newString }) =>
        newString.length >= length &&
        content
          .slice(
            Math.max(0, at + length - newString.length),
            at + newString.length
          )
          .includes(newString)
    )
  const holdsOld = placesOf(content, forms).some(
    (place) => !partOfNew(place.at, place.oldString.length)
  )
  if (holdsOld) return "not_applied"
  return forms.some(({ newString }) => content.includes(newString))
    ? "done"
    : "unknown"
}

/** The content with the one place of the old text replaced. */
function applyEdit(content: string, path: string, texts: Texts): string {
  const places = placesOf(content, formsOf(content, texts))
  const [place] = places
  if (place === undefined) {
    throw new ToolError(
      `The text of oldString is not in ${path}. Read the file, then copy the text exactly, with its spaces and line breaks.`
    )
  }
  if (places.length > 1) {
    throw new ToolError(
      `The text of oldString is in ${path} ${places.length} times. Add more of the text around it, so that it names one place.`
    )
  }
  // Slices, not `String.replace`, which reads `$&` in the new text.
  const after =
    content.slice(0, place.at) +
    place.newString +
    content.slice(place.at + place.oldString.length)
  if (after === content) {
    throw new ToolError(
      "oldString and newString are the same, so the edit changes nothing."
    )
  }
  // The reconcile must be able to tell the two states apart, else a crash
  // could make the edit happen twice.
  if (
    editState(content, texts) !== "not_applied" ||
    editState(after, texts) !== "done"
  ) {
    throw new ToolError(
      `The old and the new text overlap in ${path}, so nothing could tell later if this edit took effect. Add more of the text around it to oldString and newString.`
    )
  }
  return after
}

export function createFsTools(options: FollowOptions = {}) {
  const read = defineTool({
    name: "fs.read",
    description: `Read a text file of the workspace. Each line of the result is the line number, a tab, and the text. Give offset and limit to read one part. Above ${outputLimits.maxChars} characters the middle of the result is cut.`,
    effect: "read",
    needsSandbox: true,
    input: z.object({
      path: filePath,
      offset: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("The first line to read. The default is 1."),
      limit: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("The most lines to read. The default is all of them."),
    }),
    handler: async (input, context) => {
      const sandbox = sandboxOf("fs.read", context)
      const path = resolvePath(input.path)
      const content = (await readText(sandbox, path)).replace(/^\ufeff/, "")
      if (content === "") return `${path} is empty.`
      const lines = content.split("\n")
      if (content.endsWith("\n")) lines.pop()
      const first = input.offset ?? 1
      if (first > lines.length) {
        throw new ToolError(
          `${path} has ${lines.length} lines, so it has no line ${first}.`
        )
      }
      const last = Math.min(
        lines.length,
        first - 1 + (input.limit ?? lines.length)
      )
      const numbered = lines
        .slice(first - 1, last)
        .map((line, index) => `${first + index}\t${cleanLine(line)}`)
      const result = cutOutput(numbered.join("\n"), path)
      return first === 1 && last === lines.length
        ? result
        : `${result}\n[Lines ${first} to ${last} of ${lines.length}.]`
    },
  })

  const search = defineTool({
    name: "fs.search",
    description: `Search the workspace with ripgrep. With the target "content", the default, the pattern is a regular expression, each result line is \`file:line:text\`, and what .gitignore names is left out. With the target "names", the pattern is a glob on the file path, and the result is the paths of the files. Paths are from ${REPO}.`,
    effect: "read",
    needsSandbox: true,
    input: z.object({
      pattern: text
        .min(1)
        .describe(
          "A regular expression for `content`. A glob such as `*.ts` or `src/**/*.test.ts` for `names`."
        ),
      path: filePath
        .optional()
        .describe(`The folder or file to search. The default is ${REPO}.`),
      target: z
        .enum(["content", "names"])
        .optional()
        .describe("What to search. The default is `content`."),
    }),
    handler: async (input, context) => {
      const sandbox = sandboxOf("fs.search", context)
      const callId = context.toolCall.id
      const wanted = posix.resolve(REPO, input.path ?? ".")
      // A search can take all of the volume, which is not a file path.
      const path = wanted === WORK ? WORK : resolvePath(wanted)
      const limitSec = Math.min(fsLimits.searchSec, sandbox.commandSec)
      // A read runs again after a crash. A search of the first attempt that
      // still runs writes the log of this call, so the call follows it.
      if ((await sandbox.status(callId)).state !== "running") {
        await sandbox.exec(
          callId,
          searchCommand(input.pattern, path, input.target ?? "content"),
          { timeoutSeconds: limitSec }
        )
      }
      const status = await follow(sandbox, callId, limitSec, options)
      if (status.state === "lost") {
        throw new Error(
          "The search was killed when the host or its container stopped."
        )
      }
      const output = cutOutput(cleanText(status.output), logOf(callId))
      if (status.timedOut) {
        throw new ToolError(
          `The search was killed after ${limitSec} s, at its time limit. Search a smaller folder. Its output so far:\n${output}`
        )
      }
      if (status.exitCode === 0) return output
      if (status.exitCode === 1) return "No match."
      throw new ToolError(
        `The search failed with exit code ${status.exitCode}:\n${output}`
      )
    },
  })

  const write = defineTool({
    name: "fs.write",
    description:
      "Write a whole text file in the workspace, and make its folders. It replaces a file that exists. The result is the diff.",
    effect: "write",
    output: "diff",
    needsSandbox: true,
    input: z.object({
      path: filePath,
      content: z.string().describe("The whole new content of the file."),
    }),
    // The file tells if the write took effect (M4 6.5).
    reconcile: async (context) => {
      const sandbox = sandboxOf("fs.write", context)
      if (isOutside(context.input.path)) return null
      const path = resolvePath(context.input.path)
      const wanted = encoder.encode(context.input.content)
      // A file larger than the content does not hold it.
      const bytes = await checkBytes(sandbox, path, wanted.length)
      if (
        bytes === undefined ||
        bytes === "too_large" ||
        Buffer.compare(bytes, wanted) !== 0
      ) {
        return null
      }
      return `${path} has the content of this call, so the write took effect before the run stopped. Its diff is not known.`
    },
    handler: async ({ content, ...input }, context) => {
      const sandbox = sandboxOf("fs.write", context)
      const path = resolvePath(input.path)
      const old = await readBytes(sandbox, path)
      const before =
        old === undefined || old === "too_large" ? undefined : textOf(old)
      if (before === content) {
        return `${path} already has this content, so nothing changed.`
      }
      await writeText(sandbox, path, content)
      if (old !== undefined && before === undefined) {
        const why = old === "too_large" ? "too large" : "not UTF-8 text"
        return `Wrote ${path}. The old file was ${why}, so there is no diff.`
      }
      if (old === undefined && content === "") {
        return `Made ${path}, an empty file.`
      }
      return diffResult(sandbox, context.toolCall.id, path, before, content)
    },
  })

  const edit = defineTool({
    name: "fs.edit",
    description:
      "Replace one exact string in a text file of the workspace. oldString must be in the file exactly one time: copy it from the file, without the line numbers, and add the lines around it when it is not unique. The result is the diff.",
    effect: "write",
    output: "diff",
    needsSandbox: true,
    input: z.object({
      path: filePath,
      oldString: z.string().min(1).describe("The text to replace."),
      newString: z.string().describe("The text that takes its place."),
    }),
    // The file tells if the edit took effect (M4 6.5). When it holds neither
    // text, the throw leaves the call to the owner.
    reconcile: async (context) => {
      const sandbox = sandboxOf("fs.edit", context)
      const { oldString, newString } = context.input
      if (isOutside(context.input.path) || oldString === newString) return null
      const path = resolvePath(context.input.path)
      // The edit can have made the file larger than the limit, by the new
      // text at the most, with Windows line ends.
      const bytes = await checkBytes(
        sandbox,
        path,
        fsLimits.maxFileBytes + 2 * Buffer.byteLength(newString)
      )
      const content =
        bytes === undefined || bytes === "too_large" ? undefined : textOf(bytes)
      const state =
        content === undefined ? "unknown" : editState(content, context.input)
      if (state === "not_applied") return null
      if (state === "unknown") {
        throw new Error(
          `The result of the edit of ${path} is not known: the file does not hold the old text or the new one.`
        )
      }
      return `The edit of ${path} took effect before the run stopped. Its diff is not known.`
    },
    handler: async (input, context) => {
      const sandbox = sandboxOf("fs.edit", context)
      const path = resolvePath(input.path)
      const before = await readText(sandbox, path)
      const after = applyEdit(before, path, input)
      await writeText(sandbox, path, after)
      return diffResult(sandbox, context.toolCall.id, path, before, after)
    },
  })

  return { read, search, write, edit }
}

/** The file tools. An agent takes them one by one: `fs.read`, `fs.edit`. */
export const fs = createFsTools()
