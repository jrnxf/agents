// The fact of a paused pool, in the words of the console banner and of
// `agents runs list` (credential health spec 4.7): "Plan token refused 14h
// ago. 6 runs of 3 agents wait." The web app imports this file, so it reads
// no clock and does no I/O.

import { shortDuration } from "../duration"

import type { ApiCredentialPause } from "../http/api-types"

const credentialOf = {
  plan: "Plan token",
  api: "API key",
} as const satisfies Record<ApiCredentialPause["pool"], string>

/** "Plan token refused 14h ago." */
export function refusedSentence(
  pause: Pick<ApiCredentialPause, "pool" | "pausedAt">,
  nowMs: number,
): string {
  const ago = shortDuration(nowMs - Date.parse(pause.pausedAt))
  return `${credentialOf[pause.pool]} refused ${ago} ago.`
}

/** "6 runs of 3 agents wait.", "1 run of 1 agent waits.", "No runs wait." */
export function waitingSentence(
  waiting: ApiCredentialPause["waiting"],
): string {
  const { runs } = waiting
  if (runs === 0) return "No runs wait."
  const agents = waiting.agents.length
  const runWord = runs === 1 ? "run" : "runs"
  const agentWord = agents === 1 ? "agent" : "agents"
  return `${runs} ${runWord} of ${agents} ${agentWord} ${runs === 1 ? "waits" : "wait"}.`
}

/** The whole fact: the refusal, then the runs that wait. */
export function credentialFact(
  pause: Pick<ApiCredentialPause, "pool" | "pausedAt" | "waiting">,
  nowMs: number,
): string {
  return `${refusedSentence(pause, nowMs)} ${waitingSentence(pause.waiting)}`
}
