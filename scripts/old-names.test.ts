// A pattern typo would let an old name back in, or block a name that stays.
import { expect, test } from "bun:test"

import { oldNames } from "./old-names"

test("the check finds each old name and leaves the names that stay", () => {
  const old = [
    "co = com.github.jrnxf.agents.runner",
    "bin/agents-runner",
    "~/Library/Application Support/agents/runner",
    String.raw`rm -rf ~/Library/Application\ Support/agents`,
    "~/Library/Logs/agents/runner.log",
    "agents://threads/1",
    'export const DATA_FOLDER = "Agents"',
    "~/.local/share/agents/runner",
    "$XDG_STATE_HOME/agents/logs",
    'clientInfo: { name: "agents", version: "1" }',
  ]
  const kept = [
    "~/Library/LaunchAgents/co.jrnxf.tiller.runner.plist",
    "https://agents.example.com",
    '<PageHeader title="Agents" />',
    "AGENTS_RUNNER_DATA=/home/user/data",
    "~/.claude/agents/reviewer.md",
  ]
  for (const line of old) expect(oldNames("a.ts", line)).toHaveLength(1)
  for (const line of kept) expect(oldNames("a.ts", line)).toEqual([])
})
