import { planLimits } from "."
import { codexProvider } from "../providers/codex"

import type { PlanLimits } from "@jrnxf/agents/chat/protocol"

/**
 * The answer of `GET /v1/limits`. The Codex probe reads the limits with the
 * provider list and keeps them for 10m, so a read after that probes again.
 */
export async function readLimits(): Promise<PlanLimits[]> {
  await codexProvider()
  return planLimits.list()
}
