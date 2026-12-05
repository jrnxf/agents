import {
  fromSdkName,
  type Agent,
  type AnyTool,
  type ToolOutput,
} from "../define"

// The name of a tool as the agent defines it. A step stores the SDK name of
// a defined tool (`mcp__...`). Undefined for a name that is not a tool name.
function plainName(toolName: string): string | undefined {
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
  toolName: string
): AnyTool | undefined {
  const name = plainName(toolName)
  return agent?.tools.find((each) => each.name === name)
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
  toolName: string
): ToolOutput {
  const tool = toolOf(agent, toolName)
  if (tool !== undefined) return tool.output ?? "text"
  const name = plainName(toolName)
  return name !== undefined && Object.hasOwn(removedToolFormats, name)
    ? removedToolFormats[name]!
    : "text"
}

// The time limit of one tool call in seconds, for the time bar of the live
// view (M4 8, E2). Undefined for a tool that states none, for an agent with
// no workspace, and for an input that does not fit the tool.
export function toolLimitSec(
  agent: Agent | undefined,
  toolName: string,
  input: unknown
): number | undefined {
  const tool = toolOf(agent, toolName)
  const limits = agent?.workspace?.limits
  if (tool?.limitSec === undefined || limits === undefined) return undefined
  const parsed = tool.input.safeParse(input)
  if (!parsed.success) return undefined
  // The schema of the tool parsed the input, as before its handler.
  return tool.limitSec(parsed.data as never, { commandSec: limits.commandSec })
}
