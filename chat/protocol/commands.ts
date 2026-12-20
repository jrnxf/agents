// The commands that change a thread, and their receipts (thread protocol spec
// 5.5). An app changes a thread only with a command. The sender makes the id
// of each command, so a retry of the same command has one effect (rule 6).
//
// The rules here are pure functions: no I/O, no clock. The runner keeps the
// receipts of a thread and calls them for each command that it takes.
import { z } from "zod"

import type { AttachmentRef } from "./events"
import type { Draft } from "./session"

// True only when A and B are the same type, in both directions.
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false

// The type checker fails here when a local schema and the type that exists
// drift apart.
type Assert<T extends true> = T

const attachmentRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["image", "file"]),
  bytes: z.number(),
})

/** A message that the page sends. The page makes its id. */
export const draftSchema = z.object({
  id: z.string(),
  text: z.string(),
  attachments: z.array(attachmentRefSchema).optional(),
  // The notes on parts of the output come with the notes spec.
})

export type DraftChecks = [
  Assert<Equal<z.infer<typeof attachmentRefSchema>, AttachmentRef>>,
  Assert<Equal<z.infer<typeof draftSchema>, Draft>>,
]

const base = {
  /** The id of the command. The sender makes it. */
  id: z.uuid(),
  /** The id of the thread. For `thread.create`, the sender makes it too. */
  thread: z.uuid(),
}

/** How a message goes in while a turn runs. */
export const sendHowSchema = z.enum(["auto", "steer", "interrupt"])
export type SendHow = z.infer<typeof sendHowSchema>

export const threadCreateSchema = z.object({
  ...base,
  type: z.literal("thread.create"),
  /** The id of the runner that owns the thread for its whole life. */
  runner: z.string(),
  place: z.object({
    repository: z.string().optional(),
    branch: z.string().optional(),
    folder: z.string().optional(),
  }),
  provider: z.string(),
  model: z.string(),
  permissionMode: z.string(),
  message: draftSchema,
})

export const messageSendSchema = z.object({
  ...base,
  type: z.literal("message.send"),
  draft: draftSchema,
  how: sendHowSchema,
})

export const queueRemoveSchema = z.object({
  ...base,
  type: z.literal("queue.remove"),
  /** The id of the queued message. */
  queued: z.string(),
})

export const turnCancelSchema = z.object({
  ...base,
  type: z.literal("turn.cancel"),
  /** The turn to cancel. A turn that has ended refuses it. */
  turn: z.string(),
})

export const turnRetrySchema = z.object({
  ...base,
  type: z.literal("turn.retry"),
})

export const approvalAnswerSchema = z.object({
  ...base,
  type: z.literal("approval.answer"),
  /** The approval to answer. One that has an answer already refuses it. */
  approval: z.string(),
  /** The two answers of today, or the id of an option of the approval. */
  answer: z.union([
    z.enum(["approve", "deny"]),
    z.object({ option: z.string() }),
  ]),
  note: z.string().optional(),
})

export const optionSetSchema = z.object({
  ...base,
  type: z.literal("option.set"),
  option: z.string(),
  value: z.string(),
})

export const threadUpdateSchema = z
  .object({
    ...base,
    type: z.literal("thread.update"),
    title: z.string().optional(),
    archived: z.boolean().optional(),
  })
  .refine((c) => c.title !== undefined || c.archived !== undefined, {
    message: "A thread.update changes the title or the archived mark.",
  })

export const threadDeleteSchema = z.object({
  ...base,
  type: z.literal("thread.delete"),
})

export const commandSchema = z.discriminatedUnion("type", [
  threadCreateSchema,
  messageSendSchema,
  queueRemoveSchema,
  turnCancelSchema,
  turnRetrySchema,
  approvalAnswerSchema,
  optionSetSchema,
  threadUpdateSchema,
  threadDeleteSchema,
])

export type Command = z.infer<typeof commandSchema>
export type CommandType = Command["type"]

/** Why the runner refused a command. */
export const refusalSchema = z.object({
  /** A code that a program reads. The list only grows (rule 7). */
  code: z.string(),
  /** A sentence for the owner. */
  message: z.string(),
})
export type Refusal = z.infer<typeof refusalSchema>

/** The codes of the refusals that this file decides. */
export const REFUSAL = {
  /** The id of a known command came again with another body. */
  idReused: "id_reused",
  /** The approval does not exist in the thread. */
  approvalUnknown: "approval_unknown",
  /** The approval has an answer already. */
  approvalAnswered: "approval_answered",
  /** The turn has ended, or never ran. */
  turnEnded: "turn_ended",
} as const

/**
 * What the runner says about a command. `seq` is the last entry that the
 * command wrote, when it wrote one.
 */
export const receiptSchema = z.discriminatedUnion("state", [
  z.object({
    command: z.uuid(),
    state: z.literal("accepted"),
    seq: z.number().int().positive().optional(),
  }),
  z.object({
    command: z.uuid(),
    state: z.literal("refused"),
    reason: refusalSchema,
  }),
])
export type Receipt = z.infer<typeof receiptSchema>

/**
 * A command that a thread took, with its receipt. The runner keeps one for
 * each command id, for the life of the thread.
 */
export type KeptCommand = { command: Command; receipt: Receipt }

/**
 * The rule of one effect (rule 6).
 * - new: the thread does not know the id. Run the command.
 * - again: the same command came again, as after a drop. Give back the first
 *   receipt, and do nothing.
 * - reused: the same id came with another body. Refuse it with this
 *   receipt, and keep the first one.
 */
export type Repeat =
  | { kind: "new" }
  | { kind: "again"; receipt: Receipt }
  | { kind: "reused"; receipt: Receipt }

export function checkRepeat(
  kept: ReadonlyMap<string, KeptCommand>,
  command: Command,
): Repeat {
  const first = kept.get(command.id)
  if (!first) return { kind: "new" }
  if (canonical(first.command) === canonical(command)) {
    return { kind: "again", receipt: first.receipt }
  }
  return {
    kind: "reused",
    receipt: refuse(command, {
      code: REFUSAL.idReused,
      message: "This command id was sent before with another body.",
    }),
  }
}

/** What a thread knows now, for the commands that name a state. */
export type ThreadView = {
  /** The id of the turn that runs now, or null when no turn runs. */
  turn: string | null
  /** Each approval of the thread, and whether it has an answer. */
  approvals: ReadonlyMap<string, "open" | "answered">
}

/**
 * The refusal of a command that names a state the thread has left, or null
 * when the state lets the command run. So an old command from the mailbox
 * cannot hit a new state.
 */
export function refuseForState(
  view: ThreadView,
  command: Command,
): Receipt | null {
  if (command.type === "approval.answer") {
    const state = view.approvals.get(command.approval)
    if (state === undefined) {
      return refuse(command, {
        code: REFUSAL.approvalUnknown,
        message: "The thread has no such approval.",
      })
    }
    if (state === "answered") {
      return refuse(command, {
        code: REFUSAL.approvalAnswered,
        message: "The approval has an answer already.",
      })
    }
  }
  if (command.type === "turn.cancel" && command.turn !== view.turn) {
    return refuse(command, {
      code: REFUSAL.turnEnded,
      message: "The turn has ended.",
    })
  }
  return null
}

/**
 * How a message goes in. `steer` and `interrupt` need a turn that runs.
 * With no turn, the message starts one, as `auto` does.
 */
export function sendHow(how: SendHow, turnRuns: boolean): SendHow {
  return turnRuns ? how : "auto"
}

function refuse(command: Command, reason: Refusal): Receipt {
  return { command: command.id, state: "refused", reason }
}

// JSON with the keys of each object in order, so two bodies that differ
// only in the order of their keys are the same command.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).toSorted(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  )
}
