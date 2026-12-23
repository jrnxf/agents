import {
  fromSdkName,
  type Agent,
  type AnyTool,
  type ToolOutput,
} from "../define"
import { bashDefaultSec } from "../runtime/sandboxed"

// The name of a tool as the agent defines it. A step stores the SDK name of
// a defined tool (`mcp__...`). Undefined for a name that is not a tool name.
function definedName(toolName: string): string | undefined {
  if (!toolName.startsWith("mcp__")) return toolName
  try {
    return fromSdkName(toolName)
  } catch {
    return undefined
  }
}

// The tool of a step, from the current definition of its agent. The event
// log and the steps store only the tool name. Undefined for a tool that the
// agent no longer has, or a name that is not a tool name.
function toolOf(
  agent: Agent | undefined,
  toolName: string,
): AnyTool | undefined {
  const name = definedName(toolName)
  return agent?.tools.find((each) => each.name === name)
}

// The block of each built-in tool of `claude` in the sandbox (M4 8, E1).
// The UI picks a block from this format, never from a tool name. A built-in
// tool that is not here, as Agent or the Task tools, shows the default text.
const builtinOutput: Readonly<Record<string, ToolOutput>> = {
  Bash: "terminal",
  Edit: "diff",
  Write: "diff",
  Read: "text",
  Grep: "text",
  Glob: "text",
  Skill: "text",
}

// The formats of the tools of design A, which the removal task deleted (M4
// 16.1). Old runs still hold their steps, and the run page shows them in the
// terminal and diff blocks as before.
const removedToolFormats: Readonly<Record<string, ToolOutput>> = {
  "shell.run": "terminal",
  "fs.write": "diff",
  "fs.edit": "diff",
}

// The output format of a tool step (M4 8, D18). Any other tool that the
// agent no longer has gives the default "text".
export function toolOutputFormat(
  agent: Agent | undefined,
  toolName: string,
): ToolOutput {
  const tool = toolOf(agent, toolName)
  if (tool !== undefined) return tool.output ?? "text"
  const builtin = Object.hasOwn(builtinOutput, toolName)
    ? builtinOutput[toolName]
    : undefined
  if (builtin !== undefined) return builtin
  const name = definedName(toolName)
  const removed =
    name !== undefined && Object.hasOwn(removedToolFormats, name)
      ? removedToolFormats[name]
      : undefined
  return removed ?? "text"
}

// The time limit of a call of the Bash tool of `claude`, in seconds: its
// `timeout` in milliseconds, else the default. `claude` takes both from the
// env that platform/runtime/sandboxed.ts sets, and the workspace limit caps
// them. A command in the background has no limit.
function bashLimitSec(input: unknown, commandSec: number): number | undefined {
  if (typeof input !== "object" || input === null) return undefined
  const { timeout, run_in_background } = input as Record<string, unknown>
  if (run_in_background === true) return undefined
  const fallback = bashDefaultSec(commandSec)
  if (typeof timeout !== "number" || !(timeout > 0)) return fallback
  return Math.min(Math.ceil(timeout / 1000), commandSec)
}

// The time limit of one tool call in seconds, for the time bar of the live
// view (M4 8, E2). Undefined for a tool that states none, for an agent with
// no workspace, and for an input that does not fit the tool.
export function toolLimitSec(
  agent: Agent | undefined,
  toolName: string,
  input: unknown,
  /** The limit of one command of the run, from its run profile. */
  commandSec: number | undefined,
): number | undefined {
  const tool = toolOf(agent, toolName)
  if (tool === undefined && toolName === "Bash" && commandSec !== undefined) {
    return bashLimitSec(input, commandSec)
  }
  if (tool?.limitSec === undefined || commandSec === undefined) return undefined
  const parsed = tool.input.safeParse(input)
  if (!parsed.success) return undefined
  // The schema of the tool parsed the input, as before its handler.
  return tool.limitSec(parsed.data as never, { commandSec })
}
