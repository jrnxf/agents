import { claudeModels, claudeModes } from "../drivers/claude/choices"

import type { ProviderInfo } from "@jrnxf/agents/chat/protocol"

/** The packaged runner carries its own Claude Code (`runner/main.ts`). */
function embedsClaude(): boolean {
  return Bun.embeddedFiles.some(
    (file) => (file as Blob & { name?: string }).name === "claude.zst",
  )
}

/**
 * Claude is ready when the runner carries its own CLI, or finds `claude` on
 * its PATH (checked on each read). Only the CLI knows its sign-in.
 */
function claudeProvider(): ProviderInfo {
  const ready = embedsClaude() || Bun.which("claude") !== null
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
