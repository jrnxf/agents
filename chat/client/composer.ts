// The composer of a protocol thread as plain data (thread screens spec 5.6,
// issue 02): what its controls do now, what its two picks show, the
// commands that it sends, and the messages on their way. The screen reads
// the stream, not the click (protocol rule 6): a pick shows the value of
// the latest `session` frame, and a sent message shows as pending until the
// stream returns it. Pure, so `bun test` covers it.
import { CLAUDE_PROVIDER, modeName, modelLabelOf } from "./providers"
import { isSentDraft } from "./session-stream"

import type {
  Command,
  Draft,
  SendHow,
  SessionInfo,
  SessionOption,
} from "../protocol"
import type { ThreadEntry } from "./thread-log"

/** What the controls of the composer do now. */
export type ComposerControls = {
  /** The session takes no message: the field and Send are off. */
  off: boolean
  /** Why the field is off, from the `session` frame. */
  reason: string | null
  /** A turn runs, or waits for the owner. */
  busy: boolean
  /**
   * What Send does now. `start`: the message starts a turn. `queue`: it
   * waits in the queue. `steer`: it goes into the live turn. Null: Send is
   * off while the turn runs.
   */
  send: "start" | "queue" | "steer" | null
  /** "Send now" cuts the turn and sends (`how: "interrupt"`). */
  sendNow: boolean
  /** The stop button can show: a turn runs and the session can cancel it. */
  stop: boolean
  /** The kinds and the size limit of a file, or false for no files. */
  attachments:
    | false
    | { kinds: readonly ("image" | "file")[]; maxBytes: number }
}

export function composerControls(state: SessionInfo | null): ComposerControls {
  if (state === null) {
    return {
      off: true,
      reason: null,
      busy: false,
      send: null,
      sendNow: false,
      stop: false,
      attachments: false,
    }
  }
  const busy = state.state === "running" || state.state === "waiting"
  const can = state.can.send
  const reason =
    typeof state.reason === "string" && state.reason !== ""
      ? state.reason
      : null
  if (can === false) {
    return {
      off: true,
      reason,
      busy,
      send: null,
      sendNow: false,
      stop: busy && state.can.cancel,
      attachments: state.can.attachments,
    }
  }
  return {
    off: false,
    reason: null,
    busy,
    send: !busy ? "start" : can.whileBusy === "none" ? null : can.whileBusy,
    sendNow: busy && can.interrupt,
    stop: busy && state.can.cancel,
    attachments: state.can.attachments,
  }
}

/** The `how` of a message that Send writes, from `composerControls`. */
export function sendHowOf(send: ComposerControls["send"]): SendHow {
  return send === "steer" ? "steer" : "auto"
}

/** A choice of a pick. */
export type PickChoice = { value: string; label: string }

/** What a pick shows: the value of the stream, and its choices. */
export type PickView = {
  /** The option id that `option.set` names. */
  option: string
  /** The second column of the model menu, when the model offers it. */
  effort?: PickView
  /** The value of the latest `session` frame. */
  value: string
  label: string
  choices: readonly PickChoice[]
  /**
   * A value that the owner picked and the stream has not returned yet. The
   * pick still shows `value`, with a sign that a change is on its way.
   */
  waiting: string | null
}

/** The picked value, while the stream does not show it yet. */
function waitingFor(sent: string | null, value: string): string | null {
  return sent === null || sent === value ? null : sent
}

function optionOf(
  state: SessionInfo | null,
  id: string,
): SessionOption | undefined {
  return state?.options.find((option) => option.id === id)
}

/**
 * The mode pick: the option `permissionMode` of the `session` frame, with
 * the names of the table in `./providers`. Null when the frame has none.
 */
export function modePick(
  state: SessionInfo | null,
  sent: string | null = null,
): PickView | null {
  const option = optionOf(state, "permissionMode")
  if (option === undefined) return null
  const values = option.choices.map((choice) => choice.value)
  if (!values.includes(option.value)) values.unshift(option.value)
  return {
    option: option.id,
    value: option.value,
    label: modeName(option.value),
    choices: values.map((value) => ({ value, label: modeName(value) })),
    waiting: waitingFor(sent, option.value),
  }
}

/** The two columns share one trigger, but each sends its own option. */
export function withEffort(
  model: PickView,
  effort: SessionOption | undefined,
  sent: string | null = null,
): PickView {
  if (!effort) return model
  const label =
    effort.choices.find((c) => c.value === effort.value)?.label ?? effort.value
  return {
    ...model,
    label: effort.value ? `${model.label} · ${label}` : model.label,
    effort: {
      option: effort.id,
      value: effort.value,
      choices: effort.choices,
      label,
      waiting: waitingFor(sent, effort.value),
    },
  }
}

export function modelPick(
  state: SessionInfo | null,
  sent: string | null = null,
  sentEffort: string | null = null,
): PickView | null {
  const option = optionOf(state, "model")
  if (option === undefined) return null
  const choices = [...option.choices]
  // Older Claude runners sent just the current value.
  const effort = optionOf(state, "effort")
  if (
    !effort &&
    choices.length <= 1 &&
    (option.value === "" || option.value.startsWith("claude-"))
  ) {
    for (const model of CLAUDE_PROVIDER.models) {
      if (!choices.some((c) => c.value === model.value)) choices.push(model)
    }
  }
  const current = choices.find((c) => c.value === option.value)
  const label = current?.label || modelLabelOf(option.value)
  if (!current) choices.unshift({ value: option.value, label })
  return withEffort(
    {
      option: option.id,
      value: option.value,
      label,
      choices,
      waiting: waitingFor(sent, option.value),
    },
    effort,
    sentEffort,
  )
}

/** Makes an id: a UUID, as each command and draft takes. */
export type MakeId = () => string

const uuid: MakeId = () => crypto.randomUUID()

/** `message.send` of a draft, with a new command id. */
export function sendCommand(
  thread: string,
  draft: Draft,
  how: SendHow,
  makeId: MakeId = uuid,
): Outgoing["command"] {
  return { type: "message.send", id: makeId(), thread, draft, how }
}

/** `option.set` of a pick. */
export function optionCommand(
  thread: string,
  option: string,
  value: string,
  makeId: MakeId = uuid,
): Command {
  return { type: "option.set", id: makeId(), thread, option, value }
}

/** `turn.cancel` of the turn that runs. */
export function cancelCommand(
  thread: string,
  turn: string,
  makeId: MakeId = uuid,
): Command {
  return { type: "turn.cancel", id: makeId(), thread, turn }
}

/** `queue.remove` of a queued message. */
export function removeCommand(
  thread: string,
  queued: string,
  makeId: MakeId = uuid,
): Command {
  return { type: "queue.remove", id: makeId(), thread, queued }
}

/** A message that the owner sent, until the stream returns it. */
export type Outgoing = {
  /** The last command that carried it. */
  command: Command & { type: "message.send" }
  /**
   * `sending`: no receipt yet. `accepted`: the stream did not return it yet.
   * `held`: the hub keeps it in its mailbox, and the delivery line follows
   * it there (spec 5.10). `refused`: the source refused it.
   */
  state: "sending" | "accepted" | "held" | "refused"
  /** The reason of a refusal, for the line under the message. */
  reason: string | null
}

/**
 * A retry of a refused message: the same draft in a new command. The same
 * command id gets the same refusal again (protocol rule 6).
 */
export function retryOutgoing(
  outgoing: Outgoing,
  makeId: MakeId = uuid,
): Outgoing {
  return {
    command: { ...outgoing.command, id: makeId() },
    state: "sending",
    reason: null,
  }
}

/**
 * True once the stream returned the message: as a `user.message` of its
 * draft (by its draft id, or by its text when the event has no id), as a
 * `steer` event with the draft id (runner queue), or in the queue of the
 * `session` frame.
 */
export function outgoingLanded(
  outgoing: Outgoing,
  entries: readonly ThreadEntry[],
  state: SessionInfo | null,
): boolean {
  const { draft } = outgoing.command
  if (state?.queued.some((queued) => queued.draftId === draft.id) === true) {
    return true
  }
  return entries.some(({ event }) => {
    if (event.type === "steer")
      return (event as { id?: unknown }).id === draft.id
    if (event.type !== "user.message") return false
    const { text, draftId } = event as { text?: unknown; draftId?: unknown }
    return (
      typeof text === "string" &&
      isSentDraft(draft, {
        text,
        ...(typeof draftId === "string" ? { draftId } : {}),
      })
    )
  })
}

/** The turn that a stop cancels: the last turn that runs. */
export function cancelTurnOf(
  turns: readonly { id: string; running: boolean }[],
): string | null {
  return turns.findLast((turn) => turn.running)?.id ?? null
}
