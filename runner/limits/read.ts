import { planLimits } from "."
import { codexProvider } from "../providers/codex"

import type { PlanLimits } from "@jrnxf/agents/chat/protocol"

/**
 * The answer of `GET /v1/limits`. The Codex probe reads the limits with the
 * provider list and keeps them for 10m. The read waits for the probe only
 * when there is no Codex reading yet. After that, a probe runs in the
 * background, and the read answers with the windows it has.
 */
export async function readLimits(): Promise<PlanLimits[]> {
  const probe = codexProvider()
  if (!planLimits.list().some(({ provider }) => provider === "codex")) {
    await probe
  }
  return planLimits.list()
}
