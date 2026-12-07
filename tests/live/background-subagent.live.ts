// The live check of a background subagent at the end of the main turn
// (Agent SDK issues 376 and 438): the main agent starts a subagent with
// run_in_background and ends its turn at once, while the subagent still
// works for about 60 s.
//
// Run: AGENTS_LIVE_PLAN_TOKEN_FILE=<path> bun run test:live background-subagent

import { query, type Options } from "@anthropic-ai/claude-agent-sdk"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  MODEL,
  REPOSITORY,
  makeBareRepository,
  planToken,
  probePodman,
  processesOf,
  startHarness,
  type Harness,
} from "./sandbox-harness"
import { migrate } from "@/platform/db/migrate"
import { readModelSpend } from "@/platform/db/model-requests"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, readEventsAfter, type RunRecord } from "@/platform/db/runs"
import { defineAgent, manual } from "@/platform/define"
import { sandboxName } from "@/platform/sandbox"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { testInstance } from "@/tests/support/sandbox"
import { until } from "@/tests/support/service-process"

const token = planToken()
const live = token === undefined ? describe.skip : describe

const backgroundAgent = defineAgent({
  id: "live-background-subagent",
  description: "Starts a subagent in the background and ends its turn",
  model: MODEL,
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  workspace: { repository: REPOSITORY, limits: { commandSec: 120 } },
  title: () => "Live background subagent",
  limits: { maxTurns: 8, maxMinutes: 6, maxUsd: 0.5 },
  prompt: () =>
    "Start the waiter subagent with the Agent tool, with run_in_background set to true and the prompt `go`. Do not wait for it and do not check on it. Right after the Agent call returns, reply with the word started and end your turn.",
})

const files: Record<string, string> = {
  "CLAUDE.md": "# Rules\n\nKeep replies short.\n",
  ".claude/agents/waiter.md": `---
name: waiter
description: Waits for a minute, then writes a marker file. Use it when asked for the waiter.
model: inherit
tools: [Bash]
---

Make exactly three Bash calls, one after the other, in the foreground:
1. \`date +%s > /work/repo/BEFORE && timeout 60 tail -f /dev/null; echo waited\`, with a timeout of 120000 ms.
2. \`date +%s > /work/repo/MARKER && echo marked\`.
3. \`ls /work/repo\`.
Then reply with the word done.
`,
  "package.json": '{ "name": "live", "private": true }\n',
}

let postgres: TestPostgres
let db: Db
let dataDir: string
let harness: Harness
const instance = testInstance()
const t0 = Date.now()
const at = () => ((Date.now() - t0) / 1000).toFixed(1)
/** Each raw message of the SDK and each hook call, with its time. */
const trace: string[] = []
const atStep: string[] = []

function marker(runId: string): string {
  const found = probePodman([
    "exec",
    sandboxName(runId),
    "sh",
    "-c",
    "cat /work/repo/BEFORE /work/repo/MARKER 2>&1; date +%s",
  ])
  return String(found.stdout).trim().replace(/\n/g, " | ")
}

// A hook that logs each call.
const logHook = async (hook: { hook_event_name: string }) => {
  const one = hook as Record<string, unknown>
  trace.push(
    `${at()} hook ${hook.hook_event_name} ${String(one.tool_name ?? "")} agent=${String(one.agent_id ?? "-")}`,
  )
  return {}
}

// The query of the SDK with a hook that logs each call, and a log of each
// raw message.
const traced: typeof query = (input) => {
  const options: Options = input.options ?? {}
  const hooks = { ...options.hooks }
  for (const name of ["PreToolUse", "PostToolUse", "SubagentStop"] as const) {
    hooks[name] = [...(hooks[name] ?? []), { hooks: [logHook] }]
  }
  const source = input.prompt as AsyncIterable<unknown>
  const prompt = (async function* () {
    for await (const one of source) {
      trace.push(`${at()} input message`)
      yield one
    }
    trace.push(`${at()} input closed`)
  })() as typeof input.prompt
  const run = query({ prompt, options: { ...options, hooks } })
  const iterate = run[Symbol.asyncIterator].bind(run)
  return Object.assign(run, {
    [Symbol.asyncIterator]() {
      const it = iterate()
      return {
        async next() {
          const step = await it.next()
          if (!step.done) {
            const m = step.value as Record<string, unknown>
            const brief = JSON.stringify(m).slice(0, 400)
            if (m.type === "result") {
              trace.push(
                `${at()} RESULT queued=${String(m.queued_turn_count)} terminal=${String(m.terminal_reason)} stop=${String(m.stop_reason)} keys=${Object.keys(m).join(",")}`,
              )
            }
            if (m.type !== "stream_event") trace.push(`${at()} msg ${brief}`)
          } else {
            trace.push(`${at()} stream done`)
          }
          return step
        },
        return: it.return?.bind(it),
        throw: it.throw?.bind(it),
      }
    },
  })
}

beforeAll(async () => {
  if (token === undefined) return
  postgres = await startPostgres()
  const url = await postgres.createDatabase()
  await migrate(url)
  db = createDb(url)
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-bgsub-")))
  const bare = makeBareRepository(dataDir, files)
  harness = startHarness({
    db,
    agents: [backgroundAgent],
    dataDir,
    bare,
    instance,
    query: traced,
    before: async (step, runId) => {
      atStep.push(
        `${at()} ${step}: marker ${marker(runId)}; processes ${JSON.stringify(processesOf(runId).filter((l) => /claude|tail|timeout/.test(l)))}`,
      )
    },
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  if (token === undefined) return
  await harness?.executor.close()
  for (const entry of (await harness?.sandbox.list()) ?? []) {
    await harness.sandbox.remove(entry.runId)
  }
  await harness?.github.stop()
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
})

live("a background subagent at the end of the main turn", () => {
  // Bug watch: Agent SDK issues 376 and 438 report that a background
  // subagent stops, or loses its hooks, when the main turn ends. With
  // `claude` 2.1.332, the stream stays open after the input closes, until
  // the subagent ends and one more turn reads its report.
  test("works on after the input closes, and the run ends after it", async () => {
    const run = await harness.executor.submit({
      agentId: backgroundAgent.id,
      trigger: { kind: "manual" },
    })
    const done: RunRecord = await until(
      "the end of the run",
      async () => {
        const one = await getRun(db, run.id)
        return one !== null &&
          ["succeeded", "failed", "cancelled"].includes(one.state)
          ? one
          : null
      },
      400_000,
    )
    const spend = await readModelSpend(db, run.id)
    console.log(
      [
        `state ${done.state}, cost ${done.costUsd}, proxy ${spend.usd} USD in ${spend.requests} requests`,
        ...atStep,
        ...trace.filter((line) => !line.includes(" msg ")),
      ].join("\n"),
    )
    expect(done.state).toBe("succeeded")
    // The subagent wrote its marker about 60 s after its first call.
    const remove = atStep.find((line) => line.includes("remove"))
    expect(remove).toMatch(/marker \d+ \| \d+ \|/)
    // Its hooks ran after the input closed.
    const closedAt = trace.findIndex((line) => line.endsWith("input closed"))
    expect(closedAt).toBeGreaterThan(-1)
    expect(
      trace
        .slice(closedAt)
        .some((line) => /hook PostToolUse Bash agent=(?!-)/.test(line)),
    ).toBe(true)
    // The run ends after the report of the subagent, not at the first result.
    const events = await readEventsAfter(db, run.id, 0)
    const results = events.filter((event) => event.type === "result")
    expect(results.length).toBeGreaterThan(1)
  }, 600_000)
})
