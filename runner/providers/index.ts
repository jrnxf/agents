import { claudeModelOptions, claudeModes } from "../drivers/claude/choices"
import { codexModes, codexProvider } from "./codex"

import type { ProviderInfo } from "@jrnxf/agents/chat/protocol"

import type { DriverModes } from "../queue/types"

/** The same ranks for the caller and target of thread.send, even when
 * both providers call a different mode "auto". */
export function providerModes(
  provider: string,
  fallback: DriverModes,
): DriverModes {
  if (provider === "claude") return claudeModes
  if (provider === "codex") return codexModes
  return fallback
}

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
export function claudeProvider(): ProviderInfo {
  const ready =
    embedsClaude() ||
    Bun.which("claude", { PATH: process.env.PATH ?? "" }) !== null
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
          notReady: "not_installed" as const,
        }),
    models: claudeModelOptions,
    defaultModel: "",
    modes: [...claudeModes.modes],
    defaultMode: claudeModes.default,
  }
}

export async function providers(): Promise<ProviderInfo[]> {
  return [claudeProvider(), (await codexProvider()).provider]
}
