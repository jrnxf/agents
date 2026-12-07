// The agent of tests/live/kill-resume.live.ts. The live service of that test
// loads this folder. Each handler writes a line to a file under
// KILL_RESUME_DIR, so the test can count the calls across two processes.
//
// With KILL_RESUME_HANG=1, notes.save saves its note, writes the file
// `entered`, and never returns. The test then kills the service during the
// call. The reconcile finds the note of the call, as a real tool would ask
// the outside system.
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { z } from "zod"

import { defineAgent, defineTool, manual } from "@/platform/define"

function dir(): string {
  const value = process.env.KILL_RESUME_DIR
  if (value === undefined || value === "") {
    throw new Error("The kill-resume agent needs KILL_RESUME_DIR.")
  }
  return value
}

/** One JSON line for each handler call, in the file `calls.jsonl`. */
export type HandlerCall = { tool: string; toolUseId: string; pid: number }

function logCall(tool: string, toolUseId: string): void {
  const line: HandlerCall = { tool, toolUseId, pid: process.pid }
  appendFileSync(join(dir(), "calls.jsonl"), `${JSON.stringify(line)}\n`)
}

function notes(): { toolUseId: string; title: string }[] {
  const path = join(dir(), "notes.jsonl")
  if (!existsSync(path)) return []
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { toolUseId: string; title: string })
}

const readNote = defineTool({
  name: "notes.read",
  description: "Reads the note with a title.",
  effect: "read",
  input: z.object({ title: z.string() }),
  handler: (input, context) => {
    logCall("notes.read", context.toolCall.id)
    return `The note ${input.title} says: pack the tent.`
  },
})

const saveNote = defineTool({
  name: "notes.save",
  description: "Saves a note with a title.",
  effect: "write",
  input: z.object({ title: z.string() }),
  handler: async (input, context) => {
    logCall("notes.save", context.toolCall.id)
    appendFileSync(
      join(dir(), "notes.jsonl"),
      `${JSON.stringify({ toolUseId: context.toolCall.id, title: input.title })}\n`,
    )
    if (process.env.KILL_RESUME_HANG === "1") {
      writeFileSync(join(dir(), "entered"), context.toolCall.id)
      await new Promise(() => undefined)
    }
    return `Saved the note ${input.title}.`
  },
  reconcile: ({ toolCall }) => {
    const note = notes().find((found) => found.toolUseId === toolCall.id)
    return note === undefined ? null : `Saved the note ${note.title}.`
  },
})

// A setup token or an API key picks its pool. With neither, the run uses the
// stored login of the machine on the plan pool.
const apiOnly =
  (process.env.CLAUDE_CODE_OAUTH_TOKEN ?? "") === "" &&
  (process.env.ANTHROPIC_API_KEY ?? "") !== ""

const shared = {
  id: "live-kill-resume",
  description: "The live kill and resume test",
  model: "claude-haiku-5-5",
  triggers: [manual()],
  tools: [readNote, saveNote],
  policy: { "notes.save": "auto" },
  limits: { maxTurns: 6 },
  title: () => "Live kill and resume",
  prompt: () =>
    'First call the notes read tool with the title "trip", and wait for its result. Then call the notes save tool one time with the title "packing". Call each tool only one time, also after a restart. Then reply with one short sentence.',
} as const

export default apiOnly
  ? defineAgent({
      ...shared,
      pool: "api",
      budget: { usdPerMonth: 5, atBudget: "ask" },
    })
  : defineAgent({
      ...shared,
      pool: "plan",
      budget: { usdPerWeek: 5, atBudget: "ask" },
    })
