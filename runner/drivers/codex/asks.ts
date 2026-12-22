// The map of the Codex approvals and questions to the cards of the owner
// (more drivers spec, section 5.5). The shapes come from
// `codex app-server generate-ts`, Codex CLI 0.167.1. Each answer that the
// owner did not give is a decline or a cancel, never an accept.
import { questionItemsSchema } from "@jrnxf/agents/chat/protocol"
import { z } from "zod"

import { innerCommand } from "./map"

import type {
  ApprovalOption,
  JsonObject,
  QuestionItem,
  QuestionReply,
} from "@jrnxf/agents/chat/protocol"

import type {
  ApprovalAsk,
  ApprovalReply,
  QuestionAnswer,
} from "../../queue/types"

/** The answers of a command or a file change approval. */
export type Decision = "accept" | "acceptForSession" | "decline" | "cancel"

/**
 * The answers of an approval (spec section 2.5). The id is the answer.
 * The session answer names what it grants, as Codex CLI 0.167.1 does, and
 * a card with no session grant leaves it out.
 */
export function approvalOptions(session: string | null): ApprovalOption[] {
  return [
    { id: "accept", label: "Allow", kind: "allow_once" },
    ...(session === null
      ? []
      : [
          {
            id: "acceptForSession",
            label: session,
            kind: "allow_always" as const,
          },
        ]),
    { id: "decline", label: "Deny", kind: "reject_once" },
    { id: "cancel", label: "Deny and stop", kind: "reject_once" },
  ]
}

// Codex keeps a session grant in its process, and the driver keeps that
// process 2m after the last turn (driver.ts).
export const SESSION_LINE =
  "A session grant lasts until the Codex process ends (2m after the last turn, or a runner restart), across turns."

const decisions: Partial<Record<string, Decision>> = {
  accept: "accept",
  acceptForSession: "acceptForSession",
  decline: "decline",
  cancel: "cancel",
}

/**
 * The Codex answer of the owner's reply. An option that the card did not
 * offer, or that is unknown, declines.
 */
export function decisionOf(
  reply: ApprovalReply,
  offered: readonly ApprovalOption[],
): Decision {
  if (reply.answer === "approve") return "accept"
  if (reply.answer === "deny") return "decline"
  const { option } = reply.answer
  if (!offered.some((one) => one.id === option)) return "decline"
  return decisions[option] ?? "decline"
}

// The lines that the thread shows when the runner answers by itself.
export const SECRET_LINE =
  "Codex asked for a secret. Type it in Codex CLI, not here."
export const declineLines: Partial<Record<string, string>> = {
  "item/permissions/requestApproval":
    "Codex asked for more permissions. The runner declined: it cannot ask for them yet.",
  "mcpServer/elicitation/request":
    "An MCP server asked for input through Codex. The runner declined: it cannot ask for it yet.",
  execCommandApproval:
    "Codex asked for an approval in its old form. The runner declined it.",
  applyPatchApproval:
    "Codex asked for an approval in its old form. The runner declined it.",
}
export const UNFIT_QUESTION_LINE =
  "Codex asked a question that this app cannot show, so the runner gave it no answer."

/** The decline of each request that the owner never sees. */
export const declines: Partial<Record<string, unknown>> = {
  // Grants nothing, for this turn only.
  "item/permissions/requestApproval": { permissions: {}, scope: "turn" },
  "mcpServer/elicitation/request": {
    action: "decline",
    content: null,
    _meta: null,
  },
  // The v1 answer (`ReviewDecision`): deny, and the turn goes on.
  execCommandApproval: {
    decision: { denied: { rejection: "The runner declined it." } },
  },
  applyPatchApproval: {
    decision: { denied: { rejection: "The runner declined it." } },
  },
}

const onTurn = { turnId: z.string(), itemId: z.string() }
const commandApproval = z.looseObject({
  ...onTurn,
  reason: z.string().nullish(),
  command: z.string().nullish(),
  cwd: z.string().nullish(),
  networkApprovalContext: z
    .looseObject({ host: z.string(), protocol: z.string() })
    .nullish(),
})
const fileApproval = z.looseObject({
  ...onTurn,
  reason: z.string().nullish(),
  grantRoot: z.string().nullish(),
})
const userInput = z.looseObject({
  ...onTurn,
  questions: z.array(
    z.looseObject({
      id: z.string(),
      header: z.string(),
      question: z.string(),
      // Not a strict boolean: a question that does not say false is secret.
      isSecret: z.unknown(),
      options: z
        .array(z.looseObject({ label: z.string(), description: z.string() }))
        .nullish(),
    }),
  ),
})

/** The place of an item in the thread: its step, if the map has one. */
export type ItemLookup = (itemId: string) => {
  step: number | null
  item: unknown
}

const fileChanges = z.looseObject({
  changes: z.array(
    z.looseObject({
      path: z.string(),
      kind: z.looseObject({ type: z.string() }),
    }),
  ),
})

/**
 * The card of a command approval or a file change approval, with the
 * Codex turn that asks. Null when the request does not fit its shape.
 */
export function approvalAsk(
  method: string,
  params: unknown,
  lookup: ItemLookup,
): { turnId: string; ask: ApprovalAsk } | null {
  if (method === "item/commandExecution/requestApproval") {
    const one = commandApproval.safeParse(params)
    if (!one.success) return null
    const { turnId, itemId, reason, cwd, networkApprovalContext } = one.data
    const command =
      typeof one.data.command === "string"
        ? innerCommand(one.data.command)
        : null
    const input: JsonObject = {
      ...(command === null ? {} : { command }),
      ...(cwd ? { cwd } : {}),
      ...(networkApprovalContext ? { host: networkApprovalContext.host } : {}),
    }
    const effect = [
      cwd ? `In ${cwd}` : null,
      command === null ? null : `$ ${command}`,
      networkApprovalContext
        ? `Network access to ${networkApprovalContext.host} (${networkApprovalContext.protocol})`
        : null,
      SESSION_LINE,
    ]
    return {
      turnId,
      ask: {
        step: lookup(itemId).step,
        toolName: "Bash",
        toolUseId: itemId,
        input,
        reason: reason ?? null,
        question:
          reason?.trim() ||
          (command === null
            ? "Codex wants to run a command."
            : `Codex wants to run \`${command}\`.`),
        effect: effect.filter((line) => line !== null).join("\n"),
        fields: [],
        body: null,
        calls: 1,
        options: approvalOptions(
          networkApprovalContext
            ? `Allow network access to \`${networkApprovalContext.host}\` for the rest of the session`
            : "Allow this command for the rest of the session",
        ),
      },
    }
  }
  if (method === "item/fileChange/requestApproval") {
    const one = fileApproval.safeParse(params)
    if (!one.success) return null
    const { turnId, itemId, reason, grantRoot } = one.data
    // The approval names the item, and the item holds the files.
    const found = lookup(itemId)
    const parsed = fileChanges.safeParse(found.item)
    const changes = parsed.success
      ? parsed.data.changes.map(({ path, kind }) => ({ path, kind: kind.type }))
      : []
    const only = changes.length === 1 ? changes[0] : undefined
    const effect = [
      ...changes.map(({ path, kind }) => `${kind} ${path}`),
      ...(grantRoot ? [`Write access to ${grantRoot}`] : []),
      SESSION_LINE,
    ]
    return {
      turnId,
      ask: {
        step: found.step,
        toolName: only ? "Edit" : "MultiEdit",
        toolUseId: itemId,
        input: { changes, ...(grantRoot ? { grantRoot } : {}) },
        reason: reason ?? null,
        question:
          reason?.trim() ||
          (only
            ? `Codex wants to change \`${only.path}\`.`
            : changes.length > 1
              ? `Codex wants to change ${changes.length} files.`
              : "Codex wants to change files."),
        effect: effect.join("\n"),
        fields: [],
        body: null,
        calls: 1,
        options: approvalOptions(
          grantRoot
            ? `Allow writes under \`${grantRoot}\` for the rest of the session`
            : "Allow changes to these files for the rest of the session",
        ),
      },
    }
  }
  return null
}

/** A Codex question request, split into what the owner sees and the rest. */
export type QuestionPlan = {
  turnId: string
  itemId: string
  /** The id of each Codex question, secret or not, in order. */
  ids: string[]
  /** The items of the card, each with its Codex id. Empty when all are secret. */
  shown: (QuestionItem & { id: string })[]
  /** True when a question was secret. */
  secret: boolean
}

/**
 * The plan of a question request. A question that is secret never goes
 * into `shown` (rule 6). Null when the request does not fit the card: the
 * driver then answers it with empty lists.
 */
export function questionPlan(params: unknown): {
  plan: QuestionPlan | null
  ids: string[]
  turnId: string | null
} {
  const one = userInput.safeParse(params)
  if (!one.success) {
    const turnId = (params as { turnId?: unknown } | undefined)?.turnId
    return {
      plan: null,
      ids: [],
      turnId: typeof turnId === "string" ? turnId : null,
    }
  }
  const { turnId, itemId, questions } = one.data
  const ids = questions.map((question) => question.id)
  const shown = questions
    .filter((question) => question.isSecret === false)
    .map(({ id, header, question, options }) => ({
      id,
      question,
      header,
      options: (options ?? []).map(({ label, description }) => ({
        label,
        description,
      })),
      multiSelect: false,
    }))
  const unique = new Set(ids).size === ids.length
  const fits =
    unique &&
    ids.length > 0 &&
    (shown.length === 0 || questionItemsSchema.safeParse(shown).success)
  if (!fits) return { plan: null, ids, turnId }
  return {
    plan: { turnId, itemId, ids, shown, secret: shown.length < ids.length },
    ids,
    turnId,
  }
}

function valuesOf(reply: QuestionReply | undefined): string[] {
  if (reply === undefined) return []
  if ("labels" in reply) return [...reply.labels]
  if ("text" in reply) return [reply.text]
  return []
}

/**
 * The Codex answer of the owner's answer. Each reply belongs to the card
 * item at its place, and goes back under that item's Codex id. A secret
 * question, a skip and a missing reply get an empty list.
 */
export function questionResult(
  ids: readonly string[],
  shown: readonly { id: string }[],
  answer: QuestionAnswer | null,
) {
  const answers: Record<string, { answers: string[] }> = {}
  for (const id of ids) answers[id] = { answers: [] }
  if (answer !== null && answer !== "skip") {
    for (const [index, item] of shown.entries()) {
      answers[item.id] = { answers: valuesOf(answer.answers[index]) }
    }
  }
  return { answers }
}
