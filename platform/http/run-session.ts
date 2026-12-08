// The state of a run as a chat session (chat/protocol/session.ts): what the
// run page can do now. The run stream sends it before the replay and at each
// change of the run state. The routes check each control again: this state
// only turns a control on or off in the page.
import { attachmentLimits } from "../attachments/limits"

import type { SessionInfo } from "@jrnxf/agents/chat/protocol"

import type { RunRecord } from "../db/runs"

const attachments = {
  kinds: ["image", "file"] as ("image" | "file")[],
  maxBytes: Math.max(attachmentLimits.imageBytes, attachmentLimits.fileBytes),
}

/**
 * The session of a run, as if it is the tip of its chat. A message to a live
 * run goes into the turn (a steer, or a note while it waits). A message after
 * the end starts a follow-up, but a ticket run takes none.
 */
export function runSession(run: RunRecord): SessionInfo {
  const none = { options: [], queued: [] }
  const followUp =
    run.trigger.kind === "ticket"
      ? (false as const)
      : { whileBusy: "steer" as const, interrupt: true }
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
      return {
        state: "failed",
        reason: run.failureMessage ?? "The run failed.",
        can: {
          send: followUp,
          cancel: false,
          approvals: false,
          attachments: followUp && attachments,
        },
        ...none,
      }
    case "succeeded":
    case "cancelled":
      return followUp === false
        ? {
            state: "ended",
            reason: "A ticket run takes no follow-up.",
            can: {
              send: false,
              cancel: false,
              approvals: false,
              attachments: false,
            },
            ...none,
          }
        : {
            state: "idle",
            can: {
              send: followUp,
              cancel: false,
              approvals: false,
              attachments,
            },
            ...none,
          }
  }
}
