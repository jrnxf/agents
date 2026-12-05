// The agent and the fake repository behind the workspace-*.jsonl recordings.
// The record script (scripts/record-sdk.ts) and the replay test share them,
// so a replay gives each call the sandbox that the model saw. The fixture
// agent of the fake service (agents/workspace-agent.ts) builds on them too.

import {
  defineAgent,
  manual,
  type AgentDefinition,
} from "../../platform/define"
import {
  createFakeSandbox,
  type FakeCommandResult,
  type FakeSandbox,
} from "../../platform/sandbox/fake"
import { fs, shellRun } from "../../platform/tools"

// The write tools run with no approval, so no input holds a `reason` field.
export const workspaceDefinition = {
  id: "workspace-agent",
  description: "An agent for the workspace recordings",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [shellRun, fs.read, fs.search, fs.write, fs.edit],
  policy: { "shell.run": "auto", "fs.write": "auto", "fs.edit": "auto" },
  limits: { maxTurns: 10 },
  workspace: { repository: "example/harbor" },
  title: () => "Workspace",
  prompt: () => "Work on the greeting.",
} satisfies AgentDefinition

export const workspaceAgent = defineAgent(workspaceDefinition)

/** The files of the repository, by their path in the workspace. */
export const workspaceFiles: Record<string, string> = {
  "repo/src/greet.ts": `export function greet(name: string): string {
  return \`Hello, \${name}.\`
}
`,
  "repo/src/greet.test.ts": `import { expect, test } from "bun:test"

import { greet } from "./greet"

test("greets by name", () => {
  expect(greet("Ada")).toBe("Hi, Ada.")
})
`,
  "repo/src/index.ts": `export * from "./greet"
`,
}

// A command writes no file in the fake sandbox, so each answer is fixed.
const commands: Record<string, FakeCommandResult> = {
  "ls -1 src": {
    exitCode: 0,
    durationMs: 40,
    output: "greet.test.ts\ngreet.ts\nindex.ts\n",
  },
  "bun test": {
    exitCode: 1,
    durationMs: 900,
    output: `src/greet.test.ts:
error: expect(received).toBe(expected)

Expected: "Hi, Ada."
Received: "Hello, Ada."

(fail) greets by name

 0 pass
 1 fail
Ran 1 test across 1 file.
`,
  },
}

// What ripgrep prints for the one search of the recordings.
const matches = `src/greet.test.ts:3:import { greet } from "./greet"
src/greet.test.ts:5:test("greets by name", () => {
src/greet.test.ts:6:  expect(greet("Ada")).toBe("Hi, Ada.")
src/greet.ts:1:export function greet(name: string): string {
src/index.ts:1:export * from "./greet"
`

/** What a command of the recordings does in this repository. */
export function answerWorkspaceCommand(command: string): FakeCommandResult {
  // Each command of a tool starts with the line that enters the clone.
  const body = command.slice(command.indexOf("\n") + 1)
  if (body.startsWith("rg ") && body.includes("--regexp='greet'")) {
    return { exitCode: 0, output: matches }
  }
  return commands[body] ?? { exitCode: 127, output: "sh: command not found\n" }
}

/** A fake sandbox of the run, with the files of the repository. */
export async function createWorkspaceSandbox(
  runId: string
): Promise<FakeSandbox> {
  const sandbox = createFakeSandbox({
    script: ({ command }) => answerWorkspaceCommand(command),
  })
  await sandbox.create(runId, {
    image: "agents-sandbox:1",
    limits: { memoryMb: 2048, cpus: 2, pids: 512, diskMb: 4096 },
  })
  for (const [path, content] of Object.entries(workspaceFiles)) {
    await sandbox.writeFile(runId, path, new TextEncoder().encode(content))
  }
  return sandbox
}
