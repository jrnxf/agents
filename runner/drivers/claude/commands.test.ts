// The slash commands of Claude Code, as the menu shows them. The risks: a
// command of the terminal shows and does nothing when picked, a symlink in a
// repository marks an outside file as a command of the repository, and a
// second list adds to the first, so a removed command stays in the menu,
// and an HTML escape of a description shows as `&lt;` (issue 15).
import { afterEach, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeCommandList, slashCommands } from "./commands"

import type { SlashCommand as SdkCommand } from "@anthropic-ai/claude-agent-sdk"
import type { SlashCommand } from "@jrnxf/tiller/chat/protocol"

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function repository(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-commands-"))
  folders.push(folder)
  mkdirSync(join(folder, ".claude", "commands"), { recursive: true })
  writeFileSync(join(folder, ".claude", "commands", "review.md"), "Review.")
  const outside = join(folder, "outside.md")
  writeFileSync(outside, "Not a command of the repository.")
  symlinkSync(outside, join(folder, ".claude", "commands", "linked.md"))
  return folder
}

function sdk(name: string, extra: Partial<SdkCommand> = {}): SdkCommand {
  return { name, description: `About ${name}.`, argumentHint: "", ...extra }
}

test("the menu hides the commands of the terminal and tags each source", () => {
  const folder = repository()
  const rows = slashCommands(
    [
      sdk("clear"),
      sdk("clear", { builtin: true }),
      sdk("config", { builtin: true }),
      sdk("review", { argumentHint: " [pr] " }),
      sdk("linked"),
      sdk("docs:check"),
      sdk("frontend-design"),
      sdk("release-notes"),
      sdk("clear"),
    ],
    { skills: ["frontend-design"], terminal: ["config"] },
    folder,
  )
  expect(rows).toEqual<SlashCommand[]>([
    { name: "clear", description: "About clear.", source: "agent" },
    {
      name: "review",
      description: "About review.",
      hint: "[pr]",
      source: "repository",
    },
    { name: "linked", description: "About linked.", source: "user" },
    { name: "docs:check", description: "About docs:check.", source: "plugin" },
    {
      name: "frontend-design",
      description: "About frontend-design.",
      source: "skill",
    },
    {
      name: "release-notes",
      description: "About release-notes.",
      source: "user",
    },
  ])
})

test("a description shows its HTML escapes as plain text", () => {
  const rows = slashCommands(
    [
      sdk("bold", {
        description: "Wraps &lt;b&gt; &amp; &quot;keeps&quot; it",
      }),
    ],
    { skills: [], terminal: [] },
    undefined,
  )
  expect(rows[0]?.description).toBe('Wraps <b> & "keeps" it')
})

test("a link keeps its query, and an escape gives no direction mark", () => {
  const rows = slashCommands(
    [
      sdk("link", {
        description:
          "Opens https://example.com/doc?id=1&copy=2 &#x202E;txt.exe",
        argumentHint: "&lt;file&gt;",
      }),
    ],
    { skills: [], terminal: [] },
    undefined,
  )
  expect(rows[0]?.description).toBe(
    "Opens https://example.com/doc?id=1&copy=2 txt.exe",
  )
  expect(rows[0]?.hint).toBe("<file>")
})

test("a list goes out once both parts came, and a new list replaces it", () => {
  const sent: SlashCommand[][] = []
  const list = makeCommandList(undefined, (rows) => sent.push(rows))
  list.rows([sdk("compact", { builtin: true }), sdk("old")])
  expect(sent).toEqual([])
  list.tags({ skills: [], terminal: [] })
  expect(sent.at(-1)?.map((row) => row.name)).toEqual(["compact", "old"])
  list.rows([sdk("compact", { builtin: true })])
  expect(sent.at(-1)?.map((row) => row.name)).toEqual(["compact"])
})
