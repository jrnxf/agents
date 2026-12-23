// The map of the Codex approvals and questions to the cards of the owner
// (more drivers spec, section 5.5). The shapes come from
// `codex app-server generate-ts`, Codex CLI 0.167.1. Each answer that the
// owner did not give is a decline or a cancel, never an accept.
import { questionItemsSchema } from "@jrnxf/agents/chat/protocol"
import { MARK_STACK } from "@jrnxf/agents/chat/server"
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
// process 2m after the last turn (driver.ts). The line is a fact of the
// card, not a line of the effect: the effect box scrolls, and a long
// command would hide the line below its fold.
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

/** The line for a note that cannot reach Codex with the answer. */
export const NO_NOTE_LINE = "Codex takes no note with an answer."

/** The steer that carries the owner's note after the answer. */
export function noteSteer(note: string) {
  return `My note on that approval: ${note}`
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
  // Older servers send no kind: it is then a command.
  kind: z.string().nullish(),
  reason: z.string().nullish(),
  command: z.string().nullish(),
  cwd: z.string().nullish(),
  networkApprovalContext: z
    .looseObject({ host: z.string(), protocol: z.string() })
    .nullish(),
  // Not in the 0.167.1 types of this request, but in the auto review of a
  // stdin write: read it if it comes.
  stdin: z.string().nullish(),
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

// Each character that shows nothing or changes how the text around it
// reads: the C0 and C1 controls and DEL (Cc), the format characters (Cf:
// the bidi controls and marks, the zero-width characters, the soft hyphen,
// the tag characters), the line and paragraph separators, lone surrogates,
// and each Default_Ignorable_Code_Point (the variation selectors, the
// Hangul fillers, the combining grapheme joiner, and the unassigned code
// points that a font draws as nothing). The mark that opens an escape is
// in the set too, with the brackets that look like it, so each "⟨" in the
// shown text starts an escape. A non-spacing mark after three others in a
// row is escaped as well, so a stack of marks cannot draw over the text
// next to it (`MARK_STACK`).
const hidden = new RegExp(
  `[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Cs}\\p{Default_Ignorable_Code_Point}\\u27E8\\u2329\\u3008\\u276C\\u27EA\\uFE64]|${MARK_STACK.source}`,
  "gu",
)

/** The escape of one character, such as `⟨U+202E⟩`. */
function escapeOf(char: string): string {
  const code = (char.codePointAt(0) ?? 0).toString(16).toUpperCase()
  return `⟨U+${code.padStart(4, "0")}⟩`
}

/**
 * Model text as the owner can read it: each character that shows nothing
 * or reorders the text shows as an escape such as `⟨U+202E⟩`, so the text
 * cannot hide or reorder what it says. A literal "⟨" is escaped too, so
 * the text cannot pass off its own words as an escape. With `lines`, a
 * newline and a tab stay; else they show as escapes as well.
 */
export function visible(text: string, lines = false): string {
  return text.replace(hidden, (char) =>
    lines && (char === "\n" || char === "\t") ? char : escapeOf(char),
  )
}

const CUT = " (cut)"

/**
 * The text, cut at `max` characters with a mark. The cut never splits a
 * surrogate pair or an escape.
 */
export function capped(text: string, max: number): string {
  if (text.length <= max) return text
  let kept = text.slice(0, max - CUT.length)
  const last = kept.charCodeAt(kept.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) kept = kept.slice(0, -1)
  const open = kept.lastIndexOf("⟨")
  if (open > kept.lastIndexOf("⟩")) kept = kept.slice(0, open)
  return kept + CUT
}

/** The longest line of an effect, and of a value in a title or a label. */
export const EFFECT_MAX = 2000
const SHORT_MAX = 200

const line = (text: string) => capped(visible(text, true), EFFECT_MAX)
// A path, a folder or a host never needs a newline, so it shows one as an
// escape: a newline there cannot push the next line of the effect away.
const flat = (text: string) => capped(visible(text), EFFECT_MAX)
const short = (text: string) => capped(visible(text), SHORT_MAX)

/** The kinds of a command approval that the card shows. */
const commandKinds = new Set(["command", "humanCommand"])

/** The line for a command approval of a kind that the card cannot show. */
export function unknownKindLine(kind: string) {
  return `Codex asked to approve an action of the kind "${short(kind)}", which this app cannot show. The runner declined it.`
}

/** The facts of a card: Codex's reason, apart from the title. */
function whyField(reason: string | null | undefined) {
  const text = reason?.trim()
  return text ? [{ label: "Why", value: line(text) }] : []
}

/** The facts of a card that offers a session grant. */
function sessionFields(reason: string | null | undefined) {
  return [...whyField(reason), { label: "Session", value: SESSION_LINE }]
}

/** A request that the card shows, or one that the runner declines. */
export type Asked =
  | { turnId: string; ask: ApprovalAsk }
  | { turnId: string; declined: string }

/**
 * The card of a command approval or a file change approval, with the
 * Codex turn that asks. The title says what Codex wants, and Codex's
 * reason is the "Why" field. Each value from the model shows its control
 * characters. A kind that the card cannot show is declined with a line.
 * Null when the request does not fit its shape.
 */
export function approvalAsk(
  method: string,
  params: unknown,
  lookup: ItemLookup,
): Asked | null {
  if (method === "item/commandExecution/requestApproval") {
    const one = commandApproval.safeParse(params)
    if (!one.success) return null
    const { turnId, itemId, reason, cwd, networkApprovalContext } = one.data
    const kind = one.data.kind ?? "command"
    const command =
      typeof one.data.command === "string"
        ? innerCommand(one.data.command)
        : null
    if (kind === "writeStdin") {
      const sent = one.data.stdin ?? command
      const effect = [
        cwd ? flat(`In ${cwd}`) : null,
        sent === null
          ? "Codex did not show the input."
          : capped(`Input: ${visible(sent)}`, EFFECT_MAX),
      ]
      return {
        turnId,
        ask: {
          step: lookup(itemId).step,
          toolName: "Bash",
          toolUseId: itemId,
          input: {
            ...(sent === null ? {} : { stdin: sent }),
            ...(cwd ? { cwd } : {}),
          },
          reason: null,
          question: "Codex wants to send input to a running command.",
          effect: effect.filter((one) => one !== null).join("\n"),
          fields: whyField(reason),
          body: null,
          calls: 1,
          // Codex names no session grant for input.
          options: approvalOptions(null),
        },
      }
    }
    if (!commandKinds.has(kind)) {
      return { turnId, declined: unknownKindLine(kind) }
    }
    const host = networkApprovalContext?.host ?? null
    const input: JsonObject = {
      ...(command === null ? {} : { command }),
      ...(cwd ? { cwd } : {}),
      ...(host === null ? {} : { host }),
    }
    const effect = [
      cwd ? flat(`In ${cwd}`) : null,
      command === null ? null : line(`$ ${command}`),
      networkApprovalContext
        ? flat(
            `Network access to ${networkApprovalContext.host} (${networkApprovalContext.protocol})`,
          )
        : null,
    ]
    return {
      turnId,
      ask: {
        step: lookup(itemId).step,
        toolName: "Bash",
        toolUseId: itemId,
        input,
        reason: null,
        question:
          command !== null
            ? `Codex wants to run \`${short(command)}\`.`
            : host !== null
              ? `Codex wants network access to \`${short(host)}\`.`
              : "Codex wants to run a command.",
        effect: effect.filter((one) => one !== null).join("\n"),
        fields: sessionFields(reason),
        body: null,
        calls: 1,
        options: approvalOptions(
          host === null
            ? "Allow this command for the rest of the session"
            : `Allow network access to \`${short(host)}\` for the rest of the session`,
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
      ...(changes.length === 0
        ? ["Codex did not name the files."]
        : changes.map(({ path, kind }) => flat(`${kind} ${path}`))),
      ...(grantRoot ? [flat(`Write access to ${grantRoot}`)] : []),
    ]
    return {
      turnId,
      ask: {
        step: found.step,
        toolName: only ? "Edit" : "MultiEdit",
        toolUseId: itemId,
        input: { changes, ...(grantRoot ? { grantRoot } : {}) },
        reason: null,
        question: only
          ? `Codex wants to change \`${short(only.path)}\`.`
          : changes.length > 1
            ? `Codex wants to change ${changes.length} files.`
            : "Codex wants to change files.",
        effect: effect.join("\n"),
        fields: sessionFields(reason),
        body: null,
        calls: 1,
        options: approvalOptions(
          grantRoot
            ? `Allow writes under \`${short(grantRoot)}\` for the rest of the session`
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
