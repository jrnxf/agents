// The fake runner plays the recordings of tests/fixtures/sdk through the
// mapper of the SDK runner, so the service, the e2e tests and the UI can run
// with no model and no claude process.

import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"

import {
  defineAgent,
  defineTool,
  manual,
  type AgentDefinition,
} from "@/platform/define"
import { toolSandbox } from "../../tests/support/sandbox"
import {
  createWorkspaceSandbox,
  workspaceAgent,
} from "../../tests/fixtures/workspace-repo"

import type { PlatformEvent } from "./events"
import { memoryLedger, type ToolLedger } from "./ledger"
import {
  createFakeRunner,
  type FakeRecordings,
  type FakeRunnerDeps,
} from "./fake-runner"
import { createEventMapper, type MapperState } from "./map-events"
import type { RunHandle, RunOutcome, ToolCall } from "./runner"
import { runnerContract, type Scenario } from "./runner-contract"

const fixtureDir = join(import.meta.dir, "..", "..", "tests", "fixtures", "sdk")
const now = () => 1_000
const context = {
  now: new Date("2026-11-28T07:00:00Z"),
  input: null,
  runNumber: 1,
}

function load(name: string): SDKMessage[] {
  return readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as SDKMessage)
}

function mapped(name: string, state?: MapperState): PlatformEvent[] {
  const mapper = createEventMapper({ state, now })
  return load(name).flatMap((message) => mapper.map(message))
}

// The tools of the recordings (scripts/record-sdk.ts). The fake runs no
// handler, so each one only returns.
const demoTool = (name: string, effect: "read" | "write") =>
  defineTool({
    name,
    description: `The ${name} tool.`,
    effect,
    input: z.object({ name: z.string() }),
    handler: async () => "done",
  })

const base: AgentDefinition = {
  id: "demo-agent",
  description: "An agent for the tests",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [
    demoTool("demo.add_event", "write"),
    demoTool("demo.read_note", "read"),
    demoTool("demo.save_note", "write"),
    demoTool("demo.send_mail", "write"),
  ],
  limits: { maxTurns: 6 },
  title: () => "Demo",
  prompt: () => "Read the note groceries.",
}
const demoAgent = defineAgent(base)
const plainAgent = defineAgent({ ...base, id: "plain-agent", tools: [] })

function runner(deps: Partial<FakeRunnerDeps> = {}) {
  return createFakeRunner({ recordings: "text", now, ...deps })
}

async function drain(
  handle: RunHandle,
  onEvent: (event: PlatformEvent) => void = () => {}
): Promise<{ events: PlatformEvent[]; outcome: RunOutcome }> {
  const events: PlatformEvent[] = []
  for await (const event of handle.events) {
    events.push(event)
    onEvent(event)
  }
  return { events, outcome: await handle.outcome }
}

// The recording and the agent of each scenario of the contract. The fake
// gives the reader of its events a turn between two messages, so an act of a
// test on an event lands before the next message, and no scenario needs a
// point to wait at.
const scenarios: Record<
  Scenario,
  { agent: typeof demoAgent; recordings: FakeRecordings }
> = {
  answer: { agent: plainAgent, recordings: { start: "text" } },
  "answer-steered-late": { agent: plainAgent, recordings: { start: "text" } },
  "answer-cut": { agent: plainAgent, recordings: { start: "text" } },
  "tool-steered": { agent: demoAgent, recordings: { start: "tool-call" } },
  "tool-steer-removed": {
    agent: demoAgent,
    recordings: { start: "tool-call" },
  },
  defer: {
    agent: demoAgent,
    recordings: {
      start: "defer-allow.start",
      resumes: ["defer-allow.resume"],
    },
  },
}

runnerContract("FakeRunner", (scenario) => {
  const { agent, recordings } = scenarios[scenario]
  return {
    runner: runner({ recordings }),
    input: { agent, run: { id: "run-0001" }, context },
  }
})

describe("FakeRunner", () => {
  test("the decider sees each call of an agent tool in the recording", async () => {
    const calls: ToolCall[] = []
    const { outcome } = await drain(
      runner({ recordings: "tool-call" }).start({
        agent: demoAgent,
        run: { id: "run-0002" },
        context,
        decide: (call) => {
          calls.push(call)
          return { decision: "allow" }
        },
      })
    )
    expect(outcome.status).toBe("finished")
    expect(calls).toEqual([
      {
        toolName: "demo.read_note",
        toolUseId: "toolu_fixture_01",
        input: { name: "groceries" },
      },
    ])
  })

  // Bug: a long command shows nothing in the run view until it ends.
  test("the output that a tool emits while it runs comes as deltas of its step, before its result", async () => {
    const reader = defineTool({
      name: "demo.read_note",
      description: "Reads a note, and tells what it does.",
      effect: "read",
      input: z.object({ name: z.string() }),
      handler: async ({ name }, context) => {
        context.emit?.(`opening ${name}\n`)
        context.emit?.("done\n")
        return "milk"
      },
    })
    const agent = defineAgent({
      ...base,
      tools: base.tools.map((tool) =>
        tool.name === "demo.read_note" ? reader : tool
      ),
    })
    const { events } = await drain(
      runner({ recordings: "tool-call", runTools: true }).start({
        agent,
        run: { id: "run-0013" },
        context,
        decide: () => ({ decision: "allow" }),
      })
    )
    const start = events.findIndex(
      (event) => event.type === "step.start" && event.kind === "tool"
    )
    const step = events[start]
    if (step?.type !== "step.start") throw new Error("no tool step")
    const outputs = events.filter((event) => event.type === "tool.output")
    expect(outputs).toEqual([
      {
        type: "tool.output",
        step: step.step,
        toolUseId: "toolu_fixture_01",
        text: "opening groceries\n",
        stored: false,
      },
      {
        type: "tool.output",
        step: step.step,
        toolUseId: "toolu_fixture_01",
        text: "done\n",
        stored: false,
      },
    ])
    const first = events.indexOf(outputs[0]!)
    const result = events.findIndex((event) => event.type === "tool.result")
    expect(first).toBeGreaterThan(start)
    expect(first).toBeLessThan(result)
  })

  test("each resume of a run plays the next recording of its list", async () => {
    const fake = runner({
      recordings: {
        start: "ask-two.start",
        resumes: ["ask-two.resume", "ask-two.resume-2"],
      },
    })
    const run = { id: "run-0003" }
    const first = await drain(fake.start({ agent: demoAgent, run, context }))
    if (first.outcome.status !== "deferred") throw new Error("No defer.")
    // The policy of the agent asks for both write tools, so both wait for
    // the owner, also the call that the SDK dropped.
    expect(first.outcome.deferred.map((call) => call.toolUseId)).toEqual([
      "toolu_fixture_01",
      "toolu_fixture_02",
    ])
    // The state goes through JSON, as the service stores it with the run.
    const savedFirst = JSON.parse(
      JSON.stringify(first.outcome.mapperState)
    ) as MapperState
    const second = await drain(
      fake.resume({
        agent: demoAgent,
        run,
        context,
        sessionId: first.outcome.sessionId ?? "",
        mapperState: savedFirst,
        decide: () => ({ decision: "defer" }),
      })
    )
    expect(second.events).toEqual(mapped("ask-two.resume", savedFirst))
    expect(second.outcome.status).toBe("deferred")
    const third = await drain(
      fake.resume({
        agent: demoAgent,
        run,
        context,
        sessionId: second.outcome.sessionId ?? "",
        mapperState: second.outcome.mapperState,
      })
    )
    expect(third.events).toEqual(
      mapped("ask-two.resume-2", second.outcome.mapperState)
    )
    expect(third.outcome.status).toBe("finished")
  })

  test("a resume asks the decider about the replayed deferred call first", async () => {
    const fake = runner({
      recordings: { start: "ask-two.start", resumes: ["ask-two.resume"] },
    })
    const run = { id: "run-0005" }
    const first = await drain(fake.start({ agent: demoAgent, run, context }))
    const calls: ToolCall[] = []
    const second = await drain(
      fake.resume({
        agent: demoAgent,
        run,
        context,
        sessionId: first.outcome.sessionId ?? "",
        mapperState: first.outcome.mapperState,
        decide: (call) => {
          calls.push(call)
          return { decision: "defer" }
        },
      })
    )
    // The SDK runs the PreToolUse hook again for the call that it replays,
    // with the same tool use id. Then the model makes its next call.
    expect(calls.map((call) => [call.toolName, call.toolUseId])).toEqual([
      ["demo.send_mail", "toolu_fixture_02"],
      ["demo.save_note", "toolu_fixture_03"],
    ])
    expect(calls[0]?.input).toEqual({
      to: "crew@example.com",
      subject: "trip",
      reason: "User asked me to email the crew about the trip.",
    })
    if (second.outcome.status !== "deferred") throw new Error("No defer.")
    expect(second.outcome.deferred.map((call) => call.toolUseId)).toEqual([
      "toolu_fixture_02",
      "toolu_fixture_03",
    ])
  })

  test("a function chooses the recordings for each agent", async () => {
    const fake = runner({
      recordings: (agent) =>
        agent.id === demoAgent.id ? { start: "tool-call" } : { start: "text" },
    })
    const demo = await drain(
      fake.start({ agent: demoAgent, run: { id: "run-0004" }, context })
    )
    const plain = await drain(
      fake.start({ agent: plainAgent, run: { id: "run-0005" }, context })
    )
    expect(demo.events).toEqual(mapped("tool-call"))
    expect(plain.events).toEqual(mapped("text"))
  })

  test("an interrupt stops the playback at the next message, and the cut model call costs nothing", async () => {
    const handle = runner({ recordings: "text" }).start({
      agent: plainAgent,
      run: { id: "run-0011" },
      context,
    })
    let interrupted: Promise<void> | null = null
    const { events, outcome } = await drain(handle, (event) => {
      if (event.type === "text.delta") interrupted ??= handle.interrupt()
    })
    await interrupted
    expect(outcome.status).toBe("interrupted")
    const deltas = (list: PlatformEvent[]) =>
      list.filter((event) => event.type === "text.delta").length
    expect(deltas(events)).toBe(1)
    expect(deltas(mapped("text"))).toBeGreaterThan(1)
    // The fake has no bill for the cut call, so the total stays at the cost
    // of the streams before.
    expect(outcome.result).toMatchObject({ totalCostUsd: 0 })
  })

  test("an interrupt does not wait for the delay between messages", async () => {
    const stuck = runner({ recordings: "text", delayMs: 60_000 })
    const handle = stuck.start({
      agent: plainAgent,
      run: { id: "run-0014" },
      context,
    })
    const { outcome } = await drain(handle, (event) => {
      if (event.type === "run.start") void handle.interrupt()
    })
    expect(outcome.status).toBe("interrupted")
  })

  // Bug: a tool changes its input, and a run plays the recorded success of a
  // workspace recording while no handler ran.
  test("each call of the workspace recordings runs its handler on the sandbox", async () => {
    const ends: string[] = []
    const memory = memoryLedger()
    const ledger: ToolLedger = {
      ...memory,
      finish: async (...args) => {
        const call = await memory.finish(...args)
        const result = call?.isError ? "an error" : "a result"
        ends.push(`${call?.toolName} ${call?.state} with ${result}`)
        return call
      },
    }
    const play = async (recording: string) => {
      const run = { id: `run-${recording}` }
      const sandbox = await createWorkspaceSandbox(run.id)
      const { outcome } = await drain(
        runner({ recordings: recording, runTools: true }).start({
          agent: workspaceAgent,
          run,
          context,
          ledger,
          sandbox: toolSandbox(sandbox, run.id, 120),
        })
      )
      expect(outcome.status).toBe("finished")
      const file = async (path: string) =>
        new TextDecoder().decode(await sandbox.readFile(run.id, path))
      return { commands: sandbox.commands(run.id), file }
    }

    const shell = await play("workspace-shell")
    expect(shell.commands).toEqual([
      "cd /work/repo || exit\nls -1 src",
      "cd /work/repo || exit\nbun test",
    ])
    const files = await play("workspace-files")
    expect(await files.file("repo/src/greet.ts")).toContain("Hi, ${name}.")
    expect(await files.file("repo/NOTES.md")).toBe("The greeting is Hi.")
    expect(ends).toEqual(
      [
        "shell.run",
        "shell.run",
        "fs.search",
        "fs.read",
        "fs.edit",
        "fs.write",
      ].map((tool) => `${tool} done with a result`)
    )
  })

  test("the module loads no part of the Agent SDK", () => {
    const transpiler = new Bun.Transpiler({ loader: "ts" })
    const seen = new Set<string>()
    const packages = new Set<string>()
    const visit = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      // scanImports drops type-only imports, as the runtime does.
      for (const { path } of transpiler.scanImports(
        readFileSync(file, "utf8")
      )) {
        if (!path.startsWith(".")) {
          packages.add(path)
          continue
        }
        const target = resolve(dirname(file), path)
        const candidates = [`${target}.ts`, join(target, "index.ts")]
        const found = candidates.find((candidate) => {
          try {
            readFileSync(candidate)
            return true
          } catch {
            return false
          }
        })
        if (!found) throw new Error(`cannot resolve ${path} from ${file}`)
        visit(found)
      }
    }
    visit(join(import.meta.dir, "fake-runner.ts"))
    expect(seen.size).toBeGreaterThan(1)
    expect(
      [...packages].filter((name) => name.startsWith("@anthropic-ai/"))
    ).toEqual([])
  })
})
