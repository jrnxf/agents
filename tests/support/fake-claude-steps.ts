// Turns a recording of tests/fixtures/sdk into steps of the fake claude
// (fake-claude.ts), so a test does not pick a line number and type a tool
// call again by hand. The fake prints the lines of the recording, and where
// the model of the recording calls an in-process tool, the fake asks the
// hook and calls the tool, as the CLI does.

import { readFileSync } from "node:fs"
import { join } from "node:path"

import type { FakeStep } from "./fake-claude"

type Json = Record<string, unknown>
type ToolStep = Extract<FakeStep, { type: "tool" }>

// The CLI names an in-process tool mcp__<server>__<tool>. Null for a tool
// of another kind, which the fake cannot call.
function toolStep(use: Json): ToolStep | null {
  const [prefix, server, ...rest] = String(use.name).split("__")
  if (prefix !== "mcp" || server === undefined || rest.length === 0) return null
  return {
    type: "tool",
    server,
    tool: rest.join("__"),
    toolUseId: String(use.id),
    input: (use.input ?? {}) as Json,
  }
}

function isInit(line: Json): boolean {
  return line.type === "system" && line.subtype === "init"
}

// The tool calls that the CLI makes after it wrote this line: each tool_use
// block of a model message, and the deferred call that a resume replays
// before its system:init. The fake runner asks its decider at the same
// lines (decideCalls in fake-runner.ts).
function toolSteps(line: Json, beforeInit: boolean): ToolStep[] {
  const uses: Json[] = []
  if (line.type === "assistant") {
    const { content } = line.message as { content: Json[] }
    uses.push(...content.filter((block) => block.type === "tool_use"))
  }
  const reason = line.terminal_reason ?? line.stop_reason
  const replayed =
    beforeInit &&
    line.type === "result" &&
    line.subtype === "success" &&
    reason === "tool_deferred_unavailable"
  if (replayed && line.deferred_tool_use) {
    uses.push(line.deferred_tool_use as Json)
  }
  return uses.flatMap((use) => toolStep(use) ?? [])
}

/**
 * The steps that play a recording, from line `from` (0-based) up to `to`,
 * with a `tool` step after each line that calls an in-process tool. The
 * step has the id and the input of the recording.
 */
export function recordedSteps(
  fixtureDir: string,
  file: string,
  range: { from?: number; to?: number } = {},
): FakeStep[] {
  const lines = readFileSync(join(fixtureDir, file), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Json)
  const initAt = lines.findIndex(isInit)
  const to = Math.min(range.to ?? lines.length, lines.length)
  const steps: FakeStep[] = []
  let from = range.from ?? 0
  for (let at = from; at < to; at++) {
    const tools = toolSteps(lines[at] ?? {}, at < initAt)
    if (tools.length === 0) continue
    steps.push({ type: "fixture", file, from, to: at + 1 }, ...tools)
    from = at + 1
  }
  if (from < to) steps.push({ type: "fixture", file, from, to })
  return steps
}
