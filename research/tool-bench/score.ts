// Blind quality scores of the passing diffs. A separate model (not the model
// of the runs) reads the task and the diff, with no arm name, no transcript
// and no run id, and scores the diff on a fixed rubric. The order is shuffled.
//
// Usage: bun research/tool-bench/score.ts <out dir>
// It writes <run dir>/score.json next to each result.json.

import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { query } from "@anthropic-ai/claude-agent-sdk"

import { claudeEnv, startProxy } from "./harness"
import { ensureDir } from "./suite"
import { taskById } from "./tasks"

const JUDGE = process.env.BENCH_JUDGE ?? "claude-opus-5-5"
const MAX_DIFF = 60_000

const RUBRIC = `You review one code change for a task. The change already passes the hidden tests of the task. Score its quality on each criterion from 1 (poor) to 5 (excellent):

- correctness: is the fix right in general, beyond the tests? Does it handle the edge cases that the task implies?
- scope: does it change only what the task needs? No unrelated edits, no left-over debug code, no stray files.
- fit: does it follow the style, the names and the patterns of the code around it?
- clarity: is the change easy to read and to review?
- tests: if the task asks for tests, are they good tests? Otherwise give 3.

Reply with only one JSON object and nothing else:
{"correctness": n, "scope": n, "fit": n, "clarity": n, "tests": n, "note": "one sentence"}`

const out = process.argv[2]
if (!out) throw new Error("usage: score.ts <out dir>")

type Item = { dir: string; taskId: string }
const items: Item[] = []
for (const taskId of readdirSync(join(out, "runs"))) {
  for (const run of readdirSync(join(out, "runs", taskId))) {
    const dir = join(out, "runs", taskId, run)
    const resultFile = join(dir, "result.json")
    if (!existsSync(resultFile) || existsSync(join(dir, "score.json"))) continue
    const result = JSON.parse(readFileSync(resultFile, "utf8"))
    if (result.check?.pass) items.push({ dir, taskId })
  }
}
// Shuffle, so the order says nothing about the arm.
for (let i = items.length - 1; i > 0; i--) {
  const j = Math.floor(Math.random() * (i + 1))
  ;[items[i], items[j]] = [items[j]!, items[i]!]
}
console.log(`scoring ${items.length} diffs with ${JUDGE}`)

const proxy = await startProxy(ensureDir(join(out, `judge-proxy-${Date.now().toString(36)}`)))
try {
  for (const item of items) {
    const task = taskById[item.taskId]!
    let diff = readFileSync(join(item.dir, "diff.patch"), "utf8")
    if (diff.length > MAX_DIFF) diff = `${diff.slice(0, MAX_DIFF)}\n[the diff is cut here: it is ${diff.length} characters long]`
    const prompt = `# The task\n\n${task.prompt}\n\n# The change (git diff)\n\n\`\`\`diff\n${diff}\n\`\`\``
    const home = mkdtempSync(join(tmpdir(), "bench-judge-"))
    let text = ""
    for await (const m of query({
      prompt,
      options: {
        model: JUDGE,
        maxTurns: 1,
        tools: [],
        settingSources: [],
        strictMcpConfig: true,
        persistSession: false,
        systemPrompt: RUBRIC,
        cwd: home,
        env: claudeEnv(`http://127.0.0.1:${proxy.port}`, home, home, process.env.PATH ?? "/usr/bin:/bin"),
      },
    })) {
      if (m.type === "result" && m.subtype === "success") text = m.result
    }
    const json = text.match(/\{[\s\S]*\}/)?.[0]
    const score = json ? JSON.parse(json) : { error: text.slice(0, 500) }
    const keys = ["correctness", "scope", "fit", "clarity", "tests"] as const
    if (!score.error) score.mean = keys.reduce((s, k) => s + Number(score[k]), 0) / keys.length
    writeFileSync(join(item.dir, "score.json"), JSON.stringify({ judge: JUDGE, ...score }, null, 2))
    console.log(`${item.taskId}: ${score.mean ?? "error"}`)
  }
} finally {
  proxy.stop()
}
