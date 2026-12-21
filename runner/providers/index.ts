import { claudeModels, claudeModes } from "../drivers/claude/choices"

import type { ProviderInfo } from "@jrnxf/agents/chat/protocol"

/** Check the runner's PATH on each read. Only the CLI knows its sign-in. */
function claudeProvider(): ProviderInfo {
  const ready = Bun.which("claude") !== null
  return {
    id: "claude",
    kind: "claude",
    label: "Claude",
    ready,
    ...(ready
      ? {}
      : {
          reason:
            "Install Claude Code, then run `claude` in a terminal to sign in.",
        }),
    models: claudeModels.map((model) => ({
      ...model,
      efforts: ["low", "medium", "high", "xhigh", "max"],
    })),
    defaultModel: "",
    modes: [...claudeModes.modes],
    defaultMode: claudeModes.default,
  }
}

export function providers(): ProviderInfo[] {
  return [claudeProvider()]
}
