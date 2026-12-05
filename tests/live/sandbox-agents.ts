// The agents of the live checks of the sandbox path (tests/live/sandbox.live.ts).
// Each has a workspace and no tool of design A, so `claude` runs in its
// Podman sandbox with its built-in tools. The limits of the workspace are the
// defaults of the spec: 2 GiB, 2 processors and 512 processes (M4 6.9).
// Each run has a low spend cap, so the checks together cost little.

import { defineAgent, manual, type AgentDefinition } from "@/platform/define"
import { prOpen } from "@/platform/tools"

import { MODEL, REPOSITORY } from "./sandbox-harness"

const base = {
  model: MODEL,
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [],
  workspace: { repository: REPOSITORY, limits: { commandSec: 120 } },
  title: () => "Live sandbox check",
} satisfies Partial<AgentDefinition>

/** M4 6.10: CLAUDE.md, a subagent and a skill of the repository. */
export const markerAgent = defineAgent({
  ...base,
  id: "live-sandbox-markers",
  description: "Reads the marker words of the repository",
  limits: { maxTurns: 8, maxMinutes: 5, maxUsd: 0.5 },
  prompt: () =>
    [
      "Find three marker words and reply with them in one line, as `project=<word> subagent=<word> skill=<word>`.",
      "The project marker is in your instructions.",
      "Ask the marker-agent subagent for the subagent marker.",
      "Use the marker-skill skill for the skill marker.",
      "Do not read files for the subagent marker or the skill marker.",
    ].join(" "),
})

/** M4 6.4, 6.7, 6.9: a test command, an edit, a commit and pr.open. */
export const coderAgent = defineAgent({
  ...base,
  id: "live-sandbox-coder",
  description: "Fixes a failing test and opens a pull request",
  tools: [prOpen],
  limits: { maxTurns: 16, maxMinutes: 8, maxUsd: 0.8 },
  prompt: () =>
    "Run `bun test` in the repository. One test fails. Fix the bug in src/sum.ts, run `bun test` again, and commit the fix with git. Then call pr.open with a short title and a one-line body. Reply with one short sentence.",
})

/** M4 6.11: the second model request passes the cap. */
export const capAgent = defineAgent({
  ...base,
  id: "live-sandbox-cap",
  description: "Reaches its spend cap",
  limits: { maxTurns: 6, maxMinutes: 3, maxUsd: 0.01 },
  prompt: () =>
    "Run `ls` with Bash. Then run `echo done` with Bash in a second call. Then reply with one word.",
})

/** M4 6.5: a command in the background, at the end of the turn. */
export const backgroundEndAgent = defineAgent({
  ...base,
  id: "live-sandbox-background-end",
  description: "Leaves a command in the background",
  limits: { maxTurns: 4, maxMinutes: 3, maxUsd: 0.4 },
  prompt: () =>
    "Start `sleep 300` with Bash and run_in_background set to true. Do not wait for it. Then reply with the word started.",
})

/**
 * M4 6.5: a command in the background, at a cancel of the run. `claude`
 * 2.1.332 blocks a foreground `sleep`, also in a chain, so the wait is Bun.
 */
export const backgroundKillAgent = defineAgent({
  ...base,
  id: "live-sandbox-background-kill",
  description: "Leaves a command in the background, then waits",
  limits: { maxTurns: 6, maxMinutes: 3, maxUsd: 0.4 },
  prompt: () =>
    "Make two Bash calls, one after the other. First: `sleep 301`, with run_in_background set to true. Second: `bun -e 'await Bun.sleep(90000)' && echo waited`, with run_in_background set to false and a timeout of 120000 ms, so you wait for it. Only after the second call ends, reply with one word.",
})

/** M4 6.5: a hard kill of the service during a command. */
export const sleeperAgent = defineAgent({
  ...base,
  id: "live-sandbox-sleeper",
  description: "Runs one slow command",
  limits: { maxTurns: 6, maxMinutes: 5, maxUsd: 0.5 },
  prompt: () =>
    "Run `bun -e 'await Bun.sleep(25000)' && echo slept` with Bash in the foreground, with no timeout of less than 60 s. Then reply with its output.",
})

/**
 * M4 6.9: one JS test suite on 2 processors, in the babel volume of the tool
 * bench. Three packages, so jest starts its workers.
 */
export const babelAgent = defineAgent({
  ...base,
  id: "live-sandbox-babel",
  description: "Runs one test file of babel",
  workspace: { repository: REPOSITORY, limits: { commandSec: 600 } },
  limits: { maxTurns: 4, maxMinutes: 15, maxUsd: 0.5 },
  prompt: () =>
    "Run `cd /work/repo && yarn jest packages/babel-traverse packages/babel-types packages/babel-generator` with Bash, with a timeout of 600000 ms. Reply with the line of jest that counts the tests.",
})

/**
 * M4 8: one call of each built-in tool that the transcript shows, for the
 * recording of scripts/record-sandbox.ts. The slow command gives
 * tool_progress frames and the live output of the wrapper.
 */
export const builtinsAgent = defineAgent({
  ...base,
  id: "live-sandbox-builtins",
  description: "Calls each built-in tool once",
  limits: { maxTurns: 16, maxMinutes: 6, maxUsd: 0.8 },
  prompt: () =>
    [
      "Do these steps in order, one tool call each, and do not run steps in parallel.",
      "1. Glob for `src/**/*.ts`.",
      "2. Grep for `export function` in src.",
      "3. Read src/sum.ts.",
      "4. Edit src/sum.ts to return a + b instead of a - b.",
      "5. Write a new file NOTES.md with two short lines about the fix.",
      "6. Use the note-skill skill.",
      "7. Ask the file-counter subagent how many files are in src.",
      "8. Run `bun -e 'for (let i = 1; i <= 12; i++) { console.log(\"tick \" + i); await Bun.sleep(1000) }'` with Bash in the foreground, with a timeout of 60000 ms.",
      "9. Run `bun test` with Bash.",
      "Then reply with one short sentence.",
    ].join("\n"),
})

/** The repository of builtinsAgent. */
export const builtinsFiles: Record<string, string> = {
  "CLAUDE.md": "# Rules\n\nKeep replies short.\n",
  ".claude/agents/file-counter.md": `---
name: file-counter
description: Counts the files of a folder. Use it when someone asks how many files a folder holds.
model: inherit
tools: [Glob, Bash]
---

Count the files with one Glob call, then check the count with \`ls -1 <folder> | wc -l\` in Bash. Reply with the number only.
`,
  ".claude/skills/note-skill/SKILL.md": `---
name: note-skill
description: Gives the rule for notes.
---

A note has at most two lines.
`,
  "package.json": '{ "name": "live", "private": true }\n',
  "src/sum.ts":
    "export function sum(a: number, b: number): number {\n  return a - b\n}\n",
  "src/sum.test.ts":
    'import { expect, test } from "bun:test"\n\nimport { sum } from "./sum"\n\ntest("adds", () => {\n  expect(sum(2, 3)).toBe(5)\n})\n',
}
