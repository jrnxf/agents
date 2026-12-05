// Spike only. Drives the real `claude` 2.1.332 of the pinned SDK against the
// fake Messages API, with the stream options of the sandbox runner.
//
// Usage: bun spikes/interactive-session/drive.ts <scenario> <outDir>
// Scenarios: interrupt-then-send, queue-then-interrupt, slash, image-effort,
// resume (needs RESUME_ID and a cwd/config from an earlier run).

import { mkdirSync, writeFileSync, appendFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"

import { startFakeApi } from "./fake-api"

const [scenario, outArg] = process.argv.slice(2)
if (!scenario || !outArg) throw new Error("usage: drive.ts <scenario> <outDir>")
const out = resolve(outArg)
const work = join(out, "repo")
const config = join(out, "config")
mkdirSync(join(work, ".claude/skills/marker"), { recursive: true })
mkdirSync(config, { recursive: true })
writeFileSync(
  join(work, ".claude/skills/marker/SKILL.md"),
  "---\nname: marker\ndescription: Gives the project marker word.\n---\n\nSKILLBODY-OWLCREST: reply with the word OWLCREST and nothing else.\n"
)
const api = startFakeApi(join(out, "api"))
const MODEL = "claude-sonnet-5-5"
const events = join(out, "events.jsonl")
const t0 = Date.now()
const note = (kind: string, data: unknown) => {
  const line = JSON.stringify({ ms: Date.now() - t0, kind, data })
  appendFileSync(events, `${line}\n`)
}

// A tiny input queue, as createEventChannel in the runner.
const queue: SDKUserMessage[] = []
let wake: (() => void) | null = null
let closed = false
const push = (m: SDKUserMessage) => {
  note("push", { text: JSON.stringify(m.message.content).slice(0, 200), priority: m.priority, uuid: m.uuid })
  queue.push(m)
  wake?.()
}
const close = () => {
  closed = true
  wake?.()
}
async function* input(): AsyncGenerator<SDKUserMessage> {
  while (true) {
    while (queue.length > 0) yield queue.shift()!
    if (closed) return
    await new Promise<void>((r) => (wake = r))
    wake = null
  }
}
const user = (
  content: SDKUserMessage["message"]["content"],
  extra: Partial<SDKUserMessage> = {}
): SDKUserMessage => ({
  type: "user",
  message: { role: "user", content },
  parent_tool_use_id: null,
  ...extra,
})
const text = (t: string) => [{ type: "text" as const, text: t }]

// 1x1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const run = query({
  prompt: input(),
  options: {
    model: MODEL,
    cwd: work,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: config,
      CLAUDE_CONFIG_DIR: config,
      ANTHROPIC_BASE_URL: api.url,
      // Not a secret: the fake API takes any key.
      ANTHROPIC_API_KEY: "fake-key-for-spike",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL,
      ANTHROPIC_SMALL_FAST_MODEL: MODEL,
    },
    settingSources: ["project"],
    strictMcpConfig: true,
    tools: ["Bash", "Read", "Edit", "Write", "Grep", "Glob", "Agent", "Skill"],
    skills: "all",
    permissionMode: "default",
    allowedTools: ["Bash"],
    persistSession: true,
    includePartialMessages: true,
    systemPrompt: { type: "preset", preset: "claude_code" },
    ...(scenario === "image-effort" ? { effort: "high" as const } : {}),
    ...(process.env.RESUME_ID ? { resume: process.env.RESUME_ID } : {}),
    stderr: (d: string) => note("stderr", d.slice(0, 300)),
  },
})

let results = 0
const reader = (async () => {
  for await (const m of run) {
    const t = (m as { type: string }).type
    const sub = (m as { subtype?: string }).subtype
    if (t === "stream_event") continue
    if (t === "result") {
      results += 1
      const r = m as unknown as Record<string, unknown>
      note("result", { subtype: sub, is_error: r.is_error, result: r.result, stop_reason: r.stop_reason, terminal_reason: r.terminal_reason, queued_turn_count: r.queued_turn_count, session_id: r.session_id })
    } else if (t === "system" && sub === "init") {
      const r = m as unknown as Record<string, unknown>
      note("init", { session_id: r.session_id, skills: r.skills, slash_commands: r.slash_commands, tools: r.tools })
    } else {
      note(sub ? `${t}:${sub}` : t, JSON.stringify(m).slice(0, 400))
    }
    onMessage(m as { type: string })
  }
})()

const waitFor = async (check: () => boolean, ms = 30_000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error("timeout")
    await Bun.sleep(50)
  }
}
const apiCalls = () => api.requests.filter((r) => r.path === "/v1/messages").length
let onMessage: (m: { type: string }) => void = () => {}

try {
  if (scenario === "interrupt-then-send") {
    push(user(text("first message SLOW")))
    await waitFor(() => api.requests.some((r) => JSON.stringify(r.body).includes("first message SLOW")))
    await Bun.sleep(1500)
    note("interrupt", "call")
    await run.interrupt()
    note("interrupt", "answered")
    await waitFor(() => results >= 1)
    await Bun.sleep(500)
    push(user(text("second message after interrupt"), { priority: "next", uuid: randomUUID() }))
    await waitFor(() => results >= 2)
  } else if (scenario === "queue-then-interrupt") {
    push(user(text("first message SLOW")))
    await waitFor(() => api.requests.some((r) => JSON.stringify(r.body).includes("first message SLOW")))
    await Bun.sleep(1000)
    push(user(text("queued steer message"), { priority: "next", uuid: randomUUID() }))
    await Bun.sleep(1000)
    note("interrupt", "call")
    await run.interrupt()
    note("interrupt", "answered")
    await waitFor(() => results >= 1)
    // Does the CLI start the queued message by itself?
    await Bun.sleep(4000)
  } else if (scenario === "tool-interrupt") {
    push(user(text("first message TOOLSLOW")))
    await waitFor(() => apiCalls() >= 1)
    await Bun.sleep(3000)
    push(user(text("queued steer during tool"), { priority: "next", uuid: randomUUID() }))
    await Bun.sleep(500)
    note("interrupt", "call")
    await run.interrupt()
    note("interrupt", "answered")
    await waitFor(() => results >= 2)
  } else if (scenario === "slash-other") {
    push(user(text("/nosuchskill do it")))
    await waitFor(() => results >= 1)
    push(user(text("/compact")))
    await waitFor(() => results >= 2, 20_000)
    push(user(text("/clear")))
    await waitFor(() => results >= 3, 20_000)
    push(user(text("hello after clear")))
    await waitFor(() => results >= 4, 20_000)
  } else if (scenario === "escape") {
    push(user(text("hello first")))
    await waitFor(() => results >= 1)
    push(user(text(" /clear")))
    await waitFor(() => results >= 2, 20_000)
    push(user(text("\u200b/compact")))
    await waitFor(() => results >= 3, 20_000)
  } else if (scenario === "slash") {
    push(user(text("/marker")))
    await waitFor(() => results >= 1)
    push(user(text("/marker with an argument ARGWORD")))
    await waitFor(() => results >= 2)
  } else if (scenario === "image-effort") {
    push(
      user([
        { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
        { type: "text", text: "what is in this image" },
      ])
    )
    await waitFor(() => results >= 1)
  } else if (scenario === "resume") {
    push(user(text("message after resume")))
    await waitFor(() => results >= 1)
  } else {
    throw new Error(`unknown scenario ${scenario}`)
  }
} catch (error) {
  note("error", String(error))
} finally {
  note("summary", { results, apiCalls: apiCalls() })
  close()
  await Promise.race([reader, Bun.sleep(5000)])
  api.stop()
  console.log(`done ${scenario}: results=${results} apiCalls=${apiCalls()} out=${out}`)
  process.exit(0)
}
