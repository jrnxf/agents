import {
  fromSdkName,
  type Agent,
  type AnyTool,
  type ToolOutput,
} from "@/platform/define"

// The tool of a step, from the current definition of its agent. The event
// log and the steps store only the tool name. Undefined for a tool that the
// agent no longer has, or a name that is not a tool name.
function toolOf(
  agent: Agent | undefined,
  toolName: string
): AnyTool | undefined {
  let name = toolName
  if (toolName.startsWith("mcp__")) {
    try {
      name = fromSdkName(toolName)
    } catch {
      return undefined
    }
  }
  return agent?.tools.find((each) => each.name === name)
}

// The output format of a tool step (M4 8, D18). A tool that the agent no
// longer has gives the default "text".
export function toolOutputFormat(
  agent: Agent | undefined,
  toolName: string
): ToolOutput {
  return toolOf(agent, toolName)?.output ?? "text"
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
