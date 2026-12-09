// The state of a run as a chat session (chat/protocol/session.ts): what the
// run page can do now. The run stream sends it before the replay and at each
// change of the run state. The routes check each control again: this state
// only turns a control on or off in the page.
import { attachmentLimits } from "../attachments/limits"
import { followUpRefusalOf } from "../controls/follow-up"

import type { SessionInfo } from "@jrnxf/agents/chat/protocol"

import type { RunRecord } from "../db/runs"

const attachments = {
  kinds: ["image", "file"] as ("image" | "file")[],
  maxBytes: Math.max(attachmentLimits.imageBytes, attachmentLimits.fileBytes),
}

/**
 * The session of a run, as if it is the tip of its chat. A message to a live
 * run goes into the turn (a steer, or a note while it waits). A message after
 * the end starts a follow-up, when the run can take one: the routes ask the
 * same function (`followUpRefusalOf`). The tip and the workspace of the chat
 * are checked only by the routes.
 */
export function runSession(run: RunRecord): SessionInfo {
  const none = { options: [], queued: [] }
  switch (run.state) {
    case "queued":
      return {
        state: "running",
        reason: "The run waits in the queue.",
        can: { send: false, cancel: true, approvals: false, attachments },
        ...none,
      }
    case "running":
      return {
        state: "running",
        can: {
          send: { whileBusy: "steer", interrupt: true },
          cancel: true,
          approvals: true,
          attachments,
        },
        ...none,
      }
    case "waiting":
      return {
        state: "waiting",
        can: {
          send: { whileBusy: "steer", interrupt: false },
          cancel: true,
          approvals: true,
          attachments,
        },
        ...none,
      }
    case "failed":
    case "succeeded":
    case "cancelled":
      return endedSession(run)
  }
}

function endedSession(run: RunRecord): SessionInfo {
  const none = { options: [], queued: [] }
  const refusal = followUpRefusalOf(run)
  const can: SessionInfo["can"] = {
    send: refusal === null ? { whileBusy: "steer", interrupt: true } : false,
    cancel: false,
    approvals: false,
    attachments: refusal === null && attachments,
  }
  // A retry of a failed run can still add a run to its chat, so the chat of
  // a failed run stays open. The retry route refuses each retry of a ticket
  // run, so the chat of that one ends.
  if (run.state === "failed" && run.trigger.kind !== "ticket") {
    return {
      state: "failed",
      reason: run.failureMessage ?? "The run failed.",
      can,
      ...none,
    }
  }
  if (refusal === null) return { state: "idle", can, ...none }
  return { state: "ended", reason: refusal.message, can, ...none }
}
