import { fromSdkName, type Agent, type ToolOutput } from "@/platform/define"

// The output format of a tool step (M4 8, D18). The event log and the steps
// store only the tool name, so the format comes from the current definition.
// A tool that the agent no longer has, or a name that is not a tool name,
// gives the default "text".
export function toolOutputFormat(
  agent: Agent | undefined,
  toolName: string
): ToolOutput {
  let name = toolName
  if (toolName.startsWith("mcp__")) {
    try {
      name = fromSdkName(toolName)
    } catch {
      return "text"
    }
  }
  const tool = agent?.tools.find((each) => each.name === name)
  return tool?.output ?? "text"
}
