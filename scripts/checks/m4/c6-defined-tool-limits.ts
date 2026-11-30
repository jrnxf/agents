// Check C6 (M4 spec, risks S2 and S3): the limits of a defined tool that
// runs in the service process, which is where a shell tool of design A runs.
//
//   big    What does the model get when a tool returns 120 000 characters?
//   abort  Does the handler learn of an interrupt of the run?
//   long   Does a call that takes 150 seconds reach the model?
//
// Usage: bun run scripts/checks/m4/c6-defined-tool-limits.ts [big|abort|long]...
//
// This is a check, not the service. It runs under the stored Claude login of
// the machine, as the checks C1 and C2 did. Each scenario is one query on a
// small model, a few cents in total. It uses streaming input and the query
// options of platform/runtime/options.ts that matter here.

import {
  createSdkMcpServer,
  query,
  tool,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const model = "haiku"
const cwd = realpathSync(mkdtempSync(join(tmpdir(), "m4-check-c6-")))

const env: Record<string, string> = {}
for (const [key, value] of Object.entries(process.env)) {
  if (value === undefined || /^(CLAUDE|ANTHROPIC)/i.test(key)) continue
  env[key] = value
}

const text = (value: string) => ({
  content: [{ type: "text" as const, text: value }],
})
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Notes = Record<string, string | number | boolean>

function signalOf(extra: unknown): AbortSignal | null {
  if (typeof extra !== "object" || extra === null) return null
  const signal: unknown = Reflect.get(extra, "signal")
  return signal instanceof AbortSignal ? signal : null
}

function resultLength(message: SDKMessage): number | null {
  if (message.type !== "user" || !Array.isArray(message.message.content)) {
    return null
  }
  for (const block of message.message.content) {
    if (block.type !== "tool_result") continue
    const content: unknown = block.content
    if (typeof content === "string") return content.length
    if (Array.isArray(content)) {
      return content
        .map((part: unknown) =>
          typeof part === "object" && part !== null && "text" in part
            ? String(part.text).length
            : 0
        )
        .reduce((sum, length) => sum + length, 0)
    }
  }
  return null
}

async function run(
  name: string,
  task: string,
  notes: Notes,
  server: ReturnType<typeof createSdkMcpServer>,
  onToolStart?: (stop: () => Promise<void>) => void
) {
  // Streaming input, as the SDK runner uses it: the input stays open until
  // the result.
  let close: () => void = () => {}
  const closed = new Promise<void>((resolve) => (close = resolve))
  async function* input(): AsyncGenerator<SDKUserMessage> {
    yield {
      type: "user",
      message: { role: "user", content: [{ type: "text", text: task }] },
      parent_tool_use_id: null,
    }
    await closed
  }
  const started = Date.now()
  const stream = query({
    prompt: input(),
    options: {
      model,
      cwd,
      env,
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      permissionMode: "default",
      maxTurns: 6,
      mcpServers: { probe: server },
      allowedTools: ["mcp__probe__big", "mcp__probe__hang", "mcp__probe__slow"],
    },
  })
  try {
    for await (const message of stream as AsyncIterable<SDKMessage>) {
      if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type === "tool_use") {
            notes["tool call at ms"] = Date.now() - started
            onToolStart?.(async () => {
              await stream.interrupt()
            })
          }
          if (block.type === "text" && block.text.trim() !== "") {
            notes["model said"] = block.text.replace(/\s+/g, " ").slice(0, 300)
          }
        }
      }
      const length = resultLength(message)
      if (length !== null) {
        notes["tool result at ms"] = Date.now() - started
        notes["tool result characters in the stream"] = length
      }
      if (message.type === "result") {
        notes["result"] = message.subtype
        notes["cost usd"] = Number(message.total_cost_usd.toFixed(4))
        close()
      }
    }
  } catch (error) {
    notes["stream threw"] = String(error).split("\n")[0] ?? ""
  } finally {
    close()
  }
  notes["total ms"] = Date.now() - started
  console.log(`\n## Scenario ${name}`)
  for (const [key, value] of Object.entries(notes)) {
    console.log(`- ${key}: ${value}`)
  }
}

const lineCount = 6000
const bigOutput = Array.from(
  { length: lineCount },
  (_, index) => `line ${String(index + 1).padStart(5, "0")} of output`
).join("\n")

async function big() {
  const notes: Notes = { "handler returned characters": bigOutput.length }
  const server = createSdkMcpServer({
    name: "probe",
    alwaysLoad: true,
    tools: [
      tool("big", "Returns the output of a long command.", {}, async () =>
        text(bigOutput)
      ),
    ],
  })
  await run(
    "big",
    `Call the tool big one time. Then answer three questions in one line: the number of the first line you can see, the number of the last line you can see (the output has ${lineCount} lines), and if the result says that it was cut or saved to a file.`,
    notes,
    server
  )
}

async function abort() {
  const notes: Notes = {}
  let handlerEnded: () => void = () => {}
  const ended = new Promise<void>((resolve) => (handlerEnded = resolve))
  const server = createSdkMcpServer({
    name: "probe",
    alwaysLoad: true,
    tools: [
      tool("hang", "Runs a command that takes long.", {}, async (_, extra) => {
        const signal = signalOf(extra)
        const start = Date.now()
        notes["handler got a signal object"] = signal !== null
        const aborted = new Promise<string>((resolve) =>
          signal?.addEventListener("abort", () => resolve("aborted"))
        )
        const outcome = await Promise.race([
          aborted,
          sleep(60_000).then(() => "ran to its end"),
        ])
        notes["handler"] = `${outcome} after ${Date.now() - start} ms`
        handlerEnded()
        return text("done")
      }),
    ],
  })
  await run("abort", "Call the tool hang one time.", notes, server, (stop) => {
    setTimeout(() => {
      notes["interrupt sent"] = true
      void stop()
    }, 5_000)
  })
  // The stream ended. Does the handler still run in this process?
  const state = await Promise.race([
    ended.then(() => "ended"),
    sleep(3_000).then(() => "still running 3 s after the stream ended"),
  ])
  console.log(`- handler after the stream: ${state}`)
}

async function long() {
  const notes: Notes = {}
  const server = createSdkMcpServer({
    name: "probe",
    alwaysLoad: true,
    tools: [
      tool("slow", "Runs a command that takes 150 seconds.", {}, async () => {
        await sleep(150_000)
        return text("exit code 0 after 150 seconds")
      }),
    ],
  })
  await run(
    "long",
    "Call the tool slow one time and wait for it. Then repeat its result.",
    notes,
    server
  )
}

const scenarios = { big, abort, long }
const wanted = process.argv.slice(2)
try {
  for (const [name, scenario] of Object.entries(scenarios)) {
    if (wanted.length > 0 && !wanted.includes(name)) continue
    await scenario()
  }
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
// A handler that still sleeps must not keep the check alive.
process.exit(0)
