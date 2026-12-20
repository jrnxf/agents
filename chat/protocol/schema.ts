// The run-time schemas of the chat protocol (thread protocol spec 5.10). Each
// type of events.ts, session.ts and stream.ts has a zod schema here, and the
// proofs at the end of the file make tsc fail when a type and its schema
// differ, in either direction. A new message gets its schema first and its
// type from `z.infer`.
//
// The schemas check a message. They do not change it: `checkEvent` and
// `checkFrame` give back the message as it came, with the fields that no
// schema names (spec rule 7). This file imports nothing but zod and the
// protocol (the chat-wall lint rule).
import { z } from "zod"

import type {
  ApprovalEvent,
  ApprovalField,
  ApprovalPullRequest,
  ApprovalRequestEvent,
  ApprovalState,
  ApprovalUpdateEvent,
  AttachmentRef,
  BackgroundAgentsEvent,
  ChangeSummary,
  ChatShowEvent,
  CheckEvent,
  CheckStepRecord,
  CheckStepState,
  CommandDeltaEvent,
  CostEvent,
  DeltaEvent,
  FileChange,
  Json,
  JsonObject,
  MirrorErrorEvent,
  ModelRefusalEvent,
  ModelSpendEvent,
  NetworkLevel,
  NoteEvent,
  RateLimitSampleEvent,
  ResultEvent,
  RunCancelEvent,
  RunStartEvent,
  SandboxEvent,
  SandboxNetworkEvent,
  SandboxProfileEvent,
  SandboxState,
  ServiceLineEvent,
  SteerDropEvent,
  SteerEvent,
  SteerNowEvent,
  SteerReadEvent,
  SteerRemoveEvent,
  StepEndEvent,
  StepKind,
  StepStartEvent,
  StepStatus,
  StepUsageEvent,
  StoredEvent,
  StoredEventBody,
  TextDeltaEvent,
  ThinkingDeltaEvent,
  TokenCounts,
  ToolInputEvent,
  ToolOutputEvent,
  ToolResultEvent,
} from "./events"
import type {
  Capabilities,
  Draft,
  OpenBlock,
  OpenState,
  OpenToolOutput,
  QueuedDraft,
  SegmentEnd,
  SessionEvent,
  SessionFrame,
  SessionInfo,
  SessionOption,
  SessionState,
  UserMessageEvent,
} from "./session"
import type {
  ApiClock,
  ApiCommandDelta,
  ApiLive,
  ApiLogged,
  ApiOutputFormat,
  ApiReset,
  ApiRunDelta,
  ApiRunEnd,
  ApiSession,
  ApiSnapshot,
  ApiStepStart,
  ApiToolInput,
  ApiToolOutput,
  RunState,
} from "./stream"

// --- Shared parts -----------------------------------------------------------

// Json is recursive, so its schema names the type. The proofs below check
// every type that holds it.
export const jsonSchema: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(jsonSchema),
    z.record(z.string(), jsonSchema),
  ]),
)

export const jsonObjectSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  jsonSchema,
)

export const stepKindSchema = z.enum(["text", "thinking", "tool"])

export const stepStatusSchema = z.enum(["done", "error", "dropped", "stopped"])

export const tokenCountsSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheCreationTokens: z.number(),
  thinkingTokens: z.number(),
})

export const attachmentRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["image", "file"]),
  bytes: z.number(),
})

export const approvalStateSchema = z.enum([
  "pending",
  "approved",
  "denied",
  "not_used",
  "cancelled",
])

export const approvalFieldSchema = z.object({
  label: z.string(),
  value: z.string(),
})

export const approvalPullRequestSchema = z.object({
  repository: z.string(),
  title: z.string(),
  body: z.string(),
  head: z.string(),
  base: z.string().nullable(),
  number: z.number().nullable(),
})

export const changeSummarySchema = z.object({
  files: z.number(),
  added: z.number(),
  removed: z.number(),
})

export const fileChangeSchema = z.object({
  path: z.string(),
  status: z.enum(["added", "modified", "deleted", "type_changed"]),
  added: z.number().nullable(),
  removed: z.number().nullable(),
  patch: z.string().nullable(),
  omitted: z.enum(["binary", "large"]).nullable(),
})

export const sandboxStateSchema = z.enum(["starting", "running", "stopped"])

export const networkLevelSchema = z.enum(["none", "limited", "full"])

export const checkStepStateSchema = z.enum([
  "pass",
  "fail",
  "timeout",
  "memory_kill",
  "not_run",
])

export const checkStepRecordSchema = z.object({
  name: z.string(),
  state: checkStepStateSchema,
  durationMs: z.number().nullable(),
  exitCode: z.number().nullable(),
  peakBytes: z.number().nullable(),
})

// --- Stored events (events.ts) ----------------------------------------------

export const runStartEventSchema = z.object({
  type: z.literal("run.start"),
  model: z.string(),
  tools: z.array(z.string()),
  sessionId: z.string(),
  resumed: z.boolean(),
})

const stepStartCommon = {
  type: z.literal("step.start"),
  step: z.number(),
  turn: z.number().optional(),
  reused: z.literal(true).optional(),
  parentToolUseId: z.string().optional(),
}

export const stepStartEventSchema = z.union([
  z.object({
    ...stepStartCommon,
    kind: z.enum(["text", "thinking"]),
    toolName: z.undefined().optional(),
    toolUseId: z.undefined().optional(),
  }),
  z.object({
    ...stepStartCommon,
    kind: z.literal("tool"),
    toolName: z.string(),
    toolUseId: z.string(),
  }),
])

export const stepEndEventSchema = z.object({
  type: z.literal("step.end"),
  step: z.number(),
  kind: stepKindSchema,
  status: stepStatusSchema,
  durationMs: z.number(),
  text: z.string().optional(),
})

export const toolInputEventSchema = z.object({
  type: z.literal("tool.input"),
  step: z.number(),
  toolName: z.string(),
  toolUseId: z.string(),
  input: jsonObjectSchema,
})

export const toolResultEventSchema = z.object({
  type: z.literal("tool.result"),
  step: z.number().nullable(),
  toolUseId: z.string(),
  isError: z.boolean(),
  output: z.string(),
})

export const approvalRequestEventSchema = z.object({
  type: z.literal("approval.request"),
  step: z.number().nullable(),
  toolName: z.string(),
  toolUseId: z.string(),
  input: jsonObjectSchema,
})

export const stepUsageEventSchema = z.object({
  ...tokenCountsSchema.shape,
  type: z.literal("step.usage"),
  step: z.number(),
})

export const costEventSchema = z.object({
  type: z.literal("cost"),
  queryCostUsd: z.number(),
  totalCostUsd: z.number(),
  steps: z.array(z.object({ step: z.number(), costUsd: z.number() })),
  estimate: z.literal(true),
})

export const rateLimitSampleEventSchema = z.object({
  type: z.literal("rate_limit.sample"),
  window: z.string().nullable(),
  utilization: z.number().nullable(),
  resetsAt: z.number().nullable(),
  status: z.string(),
})

export const resultEventSchema = z.object({
  type: z.literal("result"),
  status: z.enum(["success", "error", "deferred"]),
  subtype: z.string(),
  stopReason: z.string().nullable(),
  terminalReason: z.string().nullable(),
  apiErrorStatus: z.number().nullable().optional(),
  totalCostUsd: z.number().nullable(),
  costIsEstimate: z.literal(true),
  usage: tokenCountsSchema,
  text: z.string().nullable(),
  structuredOutput: jsonSchema.nullable(),
  errors: z.array(z.string()),
})

export const backgroundAgentsEventSchema = z.object({
  type: z.literal("background.agents"),
  count: z.number(),
})

export const mirrorErrorEventSchema = z.object({
  type: z.literal("mirror_error"),
  error: z.string(),
  sessionId: z.string(),
})

export const steerEventSchema = z.object({
  type: z.literal("steer"),
  id: z.string(),
  text: z.string(),
  attachments: z.array(attachmentRefSchema).optional(),
  lines: z.array(z.string()).optional(),
})

export const steerReadEventSchema = z.object({
  type: z.literal("steer.read"),
  id: z.string(),
})

export const steerRemoveEventSchema = z.object({
  type: z.literal("steer.remove"),
  id: z.string(),
})

export const steerDropEventSchema = z.object({
  type: z.literal("steer.drop"),
  id: z.string(),
})

export const steerNowEventSchema = z.object({
  type: z.literal("steer.now"),
  id: z.string(),
  cut: z.enum(["text", "tool", "steer"]),
  resent: z.array(z.string()),
  held: z.array(z.string()),
})

export const noteEventSchema = z.object({
  type: z.literal("note"),
  id: z.string(),
  text: z.string(),
  attachments: z.array(attachmentRefSchema).optional(),
})

export const runCancelEventSchema = z.object({
  type: z.literal("run.cancel"),
  from: z.enum(["queued", "running", "waiting"]),
  step: z.number().nullable(),
})

export const approvalEventSchema = z.object({
  type: z.literal("approval"),
  id: z.string(),
  step: z.number().nullable(),
  toolName: z.string(),
  toolUseId: z.string(),
  input: jsonObjectSchema,
  reason: z.string().nullable(),
  question: z.string(),
  effect: z.string(),
  fields: z.array(approvalFieldSchema),
  body: z.string().nullable(),
  pullRequest: approvalPullRequestSchema.nullable().optional(),
  changes: changeSummarySchema.nullable().optional(),
  calls: z.number(),
  state: z.literal("pending"),
})

export const approvalUpdateEventSchema = z.object({
  type: z.literal("approval.update"),
  id: z.string(),
  state: approvalStateSchema.exclude(["pending"]),
  note: z.string().nullable(),
})

export const modelRefusalEventSchema = z.object({
  type: z.literal("model.refusal"),
  reason: z.enum(["endpoint", "model", "feature", "cap", "busy"]),
  status: z.number(),
  message: z.string(),
})

export const modelSpendEventSchema = z.object({
  type: z.literal("model.spend"),
  usd: z.number(),
  spentUsd: z.number().optional(),
  heldUsd: z.number().optional(),
})

export const sandboxEventSchema = z.object({
  type: z.literal("sandbox"),
  state: sandboxStateSchema,
})

export const sandboxNetworkEventSchema = z.object({
  type: z.literal("sandbox.network"),
  from: networkLevelSchema,
  to: networkLevelSchema,
})

export const sandboxProfileEventSchema = z.object({
  type: z.literal("sandbox.profile"),
  notice: z.enum(["none", "waiting", "changed", "building"]),
})

export const chatShowEventSchema = z.object({
  type: z.literal("chat.show"),
  toolUseId: z.string(),
  file: attachmentRefSchema,
  caption: z.string().nullable(),
})

export const checkEventSchema = z.object({
  type: z.literal("check"),
  toolUseId: z.string(),
  source: z.enum(["check.run", "pr.open"]),
  passed: z.boolean(),
  steps: z.array(checkStepRecordSchema),
})

export const serviceLineEventSchema = z.union([
  chatShowEventSchema,
  checkEventSchema,
  modelRefusalEventSchema,
  modelSpendEventSchema,
  rateLimitSampleEventSchema,
  sandboxEventSchema,
])

/** The schema of each stored event, by its type. */
export const storedEventSchemas = {
  "run.start": runStartEventSchema,
  "step.start": stepStartEventSchema,
  "step.end": stepEndEventSchema,
  "tool.input": toolInputEventSchema,
  "tool.result": toolResultEventSchema,
  "approval.request": approvalRequestEventSchema,
  approval: approvalEventSchema,
  "approval.update": approvalUpdateEventSchema,
  "step.usage": stepUsageEventSchema,
  cost: costEventSchema,
  "rate_limit.sample": rateLimitSampleEventSchema,
  result: resultEventSchema,
  "background.agents": backgroundAgentsEventSchema,
  mirror_error: mirrorErrorEventSchema,
  steer: steerEventSchema,
  "steer.read": steerReadEventSchema,
  "steer.remove": steerRemoveEventSchema,
  "steer.drop": steerDropEventSchema,
  "steer.now": steerNowEventSchema,
  note: noteEventSchema,
  "run.cancel": runCancelEventSchema,
  "model.refusal": modelRefusalEventSchema,
  "model.spend": modelSpendEventSchema,
  sandbox: sandboxEventSchema,
  "sandbox.network": sandboxNetworkEventSchema,
  "sandbox.profile": sandboxProfileEventSchema,
  "chat.show": chatShowEventSchema,
  check: checkEventSchema,
} satisfies {
  [K in StoredEventBody["type"]]: z.ZodType<
    Extract<StoredEventBody, { type: K }>
  >
}

export const storedEventBodySchema = z.union([
  runStartEventSchema,
  stepStartEventSchema,
  stepEndEventSchema,
  toolInputEventSchema,
  toolResultEventSchema,
  approvalRequestEventSchema,
  approvalEventSchema,
  approvalUpdateEventSchema,
  stepUsageEventSchema,
  costEventSchema,
  rateLimitSampleEventSchema,
  resultEventSchema,
  backgroundAgentsEventSchema,
  mirrorErrorEventSchema,
  steerEventSchema,
  steerReadEventSchema,
  steerRemoveEventSchema,
  steerDropEventSchema,
  steerNowEventSchema,
  noteEventSchema,
  runCancelEventSchema,
  modelRefusalEventSchema,
  modelSpendEventSchema,
  sandboxEventSchema,
  sandboxNetworkEventSchema,
  sandboxProfileEventSchema,
  chatShowEventSchema,
  checkEventSchema,
])

export const storedEventSchema = z.intersection(
  storedEventBodySchema,
  z.object({ seq: z.number() }),
)

// --- Deltas (events.ts) -----------------------------------------------------

export const textDeltaEventSchema = z.object({
  type: z.literal("text.delta"),
  step: z.number(),
  text: z.string(),
  stored: z.literal(false),
})

export const thinkingDeltaEventSchema = z.object({
  type: z.literal("thinking.delta"),
  step: z.number(),
  text: z.string(),
  stored: z.literal(false),
})

export const toolOutputEventSchema = z.object({
  type: z.literal("tool.output"),
  step: z.number(),
  toolUseId: z.string(),
  text: z.string(),
  cut: z.literal(true).optional(),
  stored: z.literal(false),
})

export const commandDeltaEventSchema = z.object({
  type: z.literal("command.delta"),
  step: z.number(),
  toolUseId: z.string(),
  at: z.number(),
  text: z.string(),
  stored: z.literal(false),
})

export const deltaEventSchema = z.union([
  textDeltaEventSchema,
  thinkingDeltaEventSchema,
  toolOutputEventSchema,
  commandDeltaEventSchema,
])

// --- The session stream (session.ts) ----------------------------------------

export const cursorSchema = z.string()

export const sessionStateSchema = z.enum([
  "idle",
  "running",
  "waiting",
  "ended",
  "failed",
])

export const capabilitiesSchema = z.object({
  send: z.union([
    z.literal(false),
    z.object({
      whileBusy: z.enum(["none", "queue", "steer"]),
      interrupt: z.boolean(),
    }),
  ]),
  cancel: z.boolean(),
  approvals: z.boolean(),
  attachments: z.union([
    z.literal(false),
    z.object({
      kinds: z.array(z.enum(["image", "file"])),
      maxBytes: z.number(),
    }),
  ]),
})

export const sessionOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  value: z.string(),
  choices: z.array(z.object({ value: z.string(), label: z.string() })),
})

export const draftSchema = z.object({
  id: z.string(),
  text: z.string(),
  attachments: z.array(attachmentRefSchema).optional(),
})

export const queuedDraftSchema = z.object({
  id: z.string(),
  text: z.string(),
  draftId: z.string().optional(),
  attachments: z.array(attachmentRefSchema).optional(),
})

export const userMessageEventSchema = z.object({
  type: z.literal("user.message"),
  text: z.string(),
  draftId: z.string().optional(),
  queuedId: z.string().optional(),
  attachments: z.array(attachmentRefSchema).optional(),
})

export const sessionInfoSchema = z.object({
  state: sessionStateSchema,
  reason: z.string().optional(),
  can: capabilitiesSchema,
  options: z.array(sessionOptionSchema),
  queued: z.array(queuedDraftSchema),
})

export const openBlockSchema = z.object({
  step: z.number(),
  kind: z.enum(["text", "thinking"]),
  text: z.string(),
})

export const openToolOutputSchema = z.object({
  step: z.number(),
  toolUseId: z.string(),
  text: z.string(),
  cut: z.boolean(),
})

export const openStateSchema = z.object({
  block: openBlockSchema.nullable(),
  toolOutputs: z.array(openToolOutputSchema),
})

export const segmentEndSchema = z.enum(["succeeded", "failed", "cancelled"])

/**
 * An event of the transcript. A host can add event kinds of its own, so any
 * object with a `type` passes. `checkEvent` tells the known ones apart.
 */
export const sessionEventSchema = z.union([
  userMessageEventSchema,
  z.object({ type: z.string() }),
])

export const sessionFrameSchema = z.union([
  z.object({
    type: z.literal("event"),
    cursor: cursorSchema,
    event: sessionEventSchema,
    segment: z.string().optional(),
  }),
  z.object({
    type: z.literal("delta"),
    kind: z.enum(["text", "thinking"]),
    step: z.number(),
    text: z.string(),
    segment: z.string().optional(),
  }),
  z.object({
    type: z.literal("delta"),
    kind: z.literal("tool"),
    step: z.number(),
    toolUseId: z.string(),
    text: z.string(),
    cut: z.literal(true).optional(),
    segment: z.string().optional(),
  }),
  z.object({
    type: z.literal("delta"),
    kind: z.literal("command"),
    step: z.number(),
    toolUseId: z.string(),
    at: z.number(),
    text: z.string(),
    segment: z.string().optional(),
  }),
  z.object({
    type: z.literal("snapshot"),
    open: openStateSchema,
    segment: z.string().optional(),
  }),
  z.object({ type: z.literal("live"), segment: z.string().optional() }),
  z.object({ ...sessionInfoSchema.shape, type: z.literal("session") }),
  z.object({
    type: z.literal("end"),
    state: segmentEndSchema,
    segment: z.string().optional(),
  }),
  z.object({ type: z.literal("clock"), now: z.number() }),
  z.object({ type: z.literal("reset") }),
])

// --- The run stream (stream.ts) ---------------------------------------------

export const runStateSchema = z.enum([
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
])

export const apiOutputFormatSchema = z.enum(["text", "terminal", "diff"])

export const apiRunDeltaSchema = z.object({
  type: z.enum(["text.delta", "thinking.delta"]),
  step: z.number(),
  text: z.string(),
  snapshot: z.literal(true).optional(),
})

export const apiLoggedSchema = z.object({ loggedAt: z.number() })

export const apiClockSchema = z.object({
  type: z.literal("clock"),
  now: z.number(),
})

export const apiStepStartSchema = z.intersection(
  stepStartEventSchema,
  z.object({ seq: z.number(), output: apiOutputFormatSchema.optional() }),
)

export const apiToolInputSchema = z.object({
  ...toolInputEventSchema.shape,
  seq: z.number(),
  limitSec: z.number().optional(),
})

export const apiToolOutputSchema = z.object({
  type: z.literal("tool.output"),
  step: z.number(),
  toolUseId: z.string(),
  text: z.string(),
  snapshot: z.literal(true).optional(),
  cut: z.literal(true).optional(),
})

export const apiCommandDeltaSchema = z.object({
  type: z.literal("command.delta"),
  step: z.number(),
  toolUseId: z.string(),
  at: z.number(),
  text: z.string(),
})

export const apiRunEndSchema = z.object({
  type: z.literal("end"),
  state: segmentEndSchema,
})

export const apiSnapshotSchema = z.object({
  type: z.literal("snapshot"),
  open: openStateSchema,
})

export const apiLiveSchema = z.object({ type: z.literal("live") })

export const apiSessionSchema = z.object({
  ...sessionInfoSchema.shape,
  type: z.literal("session"),
})

export const apiResetSchema = z.object({ type: z.literal("reset") })

// --- The checks -------------------------------------------------------------

/** An event of a type that this reader does not know (spec rule 7). */
export type UnknownEvent = { type: string; [key: string]: unknown }

/** A stored event, or a user message of the session stream. */
export type KnownEvent = StoredEventBody | UserMessageEvent

/**
 * - known: the type is known and the event fits its schema.
 * - unknown: the type is not known. The reader keeps the event and skips it.
 * - invalid: the type is known and the event does not fit, or the value has
 *   no string `type`.
 */
export type EventCheck =
  | { status: "known"; event: KnownEvent }
  | { status: "unknown"; event: UnknownEvent }
  | { status: "invalid"; error: z.ZodError }

const knownEventSchemas: Record<string, z.ZodType | undefined> = {
  ...storedEventSchemas,
  "user.message": userMessageEventSchema,
}

const typedSchema = z.object({ type: z.string() })

/**
 * Checks an incoming event: a stored event, or an `event` of a frame. The
 * event comes back as it came, with each field that no schema names, such
 * as `seq` or `loggedAt`.
 */
export function checkEvent(value: unknown): EventCheck {
  const typed = typedSchema.safeParse(value)
  if (!typed.success) return { status: "invalid", error: typed.error }
  const schema = knownEventSchemas[typed.data.type]
  if (schema === undefined) {
    return { status: "unknown", event: value as UnknownEvent }
  }
  const parsed = schema.safeParse(value)
  return parsed.success
    ? { status: "known", event: value as KnownEvent }
    : { status: "invalid", error: parsed.error }
}

// --- The proofs -------------------------------------------------------------
// Each line fails tsc when a type and its schema differ in either direction.
// A union or an intersection is made flat on both sides first.

type Flat<T> = T extends unknown ? { [K in keyof T]: T[K] } : never
type Same<A, B> =
  (<T>() => T extends Flat<A> ? 1 : 2) extends <T>() => T extends Flat<B>
    ? 1
    : 2
    ? true
    : false
type Proof<A, S extends z.ZodType> =
  Same<A, z.infer<S>> extends true ? true : false
type Expect<T extends true> = T

export type SchemaProofs = [
  Expect<Proof<StepKind, typeof stepKindSchema>>,
  Expect<Proof<StepStatus, typeof stepStatusSchema>>,
  Expect<Proof<TokenCounts, typeof tokenCountsSchema>>,
  Expect<Proof<AttachmentRef, typeof attachmentRefSchema>>,
  Expect<Proof<ApprovalState, typeof approvalStateSchema>>,
  Expect<Proof<ApprovalField, typeof approvalFieldSchema>>,
  Expect<Proof<ApprovalPullRequest, typeof approvalPullRequestSchema>>,
  Expect<Proof<ChangeSummary, typeof changeSummarySchema>>,
  Expect<Proof<FileChange, typeof fileChangeSchema>>,
  Expect<Proof<SandboxState, typeof sandboxStateSchema>>,
  Expect<Proof<NetworkLevel, typeof networkLevelSchema>>,
  Expect<Proof<CheckStepState, typeof checkStepStateSchema>>,
  Expect<Proof<CheckStepRecord, typeof checkStepRecordSchema>>,
  Expect<Proof<RunStartEvent, typeof runStartEventSchema>>,
  Expect<Proof<StepStartEvent, typeof stepStartEventSchema>>,
  Expect<Proof<StepEndEvent, typeof stepEndEventSchema>>,
  Expect<Proof<ToolInputEvent, typeof toolInputEventSchema>>,
  Expect<Proof<ToolResultEvent, typeof toolResultEventSchema>>,
  Expect<Proof<ApprovalRequestEvent, typeof approvalRequestEventSchema>>,
  Expect<Proof<StepUsageEvent, typeof stepUsageEventSchema>>,
  Expect<Proof<CostEvent, typeof costEventSchema>>,
  Expect<Proof<RateLimitSampleEvent, typeof rateLimitSampleEventSchema>>,
  Expect<Proof<ResultEvent, typeof resultEventSchema>>,
  Expect<Proof<BackgroundAgentsEvent, typeof backgroundAgentsEventSchema>>,
  Expect<Proof<MirrorErrorEvent, typeof mirrorErrorEventSchema>>,
  Expect<Proof<SteerEvent, typeof steerEventSchema>>,
  Expect<Proof<SteerReadEvent, typeof steerReadEventSchema>>,
  Expect<Proof<SteerRemoveEvent, typeof steerRemoveEventSchema>>,
  Expect<Proof<SteerDropEvent, typeof steerDropEventSchema>>,
  Expect<Proof<SteerNowEvent, typeof steerNowEventSchema>>,
  Expect<Proof<NoteEvent, typeof noteEventSchema>>,
  Expect<Proof<RunCancelEvent, typeof runCancelEventSchema>>,
  Expect<Proof<ApprovalEvent, typeof approvalEventSchema>>,
  Expect<Proof<ApprovalUpdateEvent, typeof approvalUpdateEventSchema>>,
  Expect<Proof<ModelRefusalEvent, typeof modelRefusalEventSchema>>,
  Expect<Proof<ModelSpendEvent, typeof modelSpendEventSchema>>,
  Expect<Proof<SandboxEvent, typeof sandboxEventSchema>>,
  Expect<Proof<SandboxNetworkEvent, typeof sandboxNetworkEventSchema>>,
  Expect<Proof<SandboxProfileEvent, typeof sandboxProfileEventSchema>>,
  Expect<Proof<ChatShowEvent, typeof chatShowEventSchema>>,
  Expect<Proof<CheckEvent, typeof checkEventSchema>>,
  Expect<Proof<ServiceLineEvent, typeof serviceLineEventSchema>>,
  Expect<Proof<StoredEventBody, typeof storedEventBodySchema>>,
  Expect<Proof<StoredEvent, typeof storedEventSchema>>,
  Expect<Proof<TextDeltaEvent, typeof textDeltaEventSchema>>,
  Expect<Proof<ThinkingDeltaEvent, typeof thinkingDeltaEventSchema>>,
  Expect<Proof<ToolOutputEvent, typeof toolOutputEventSchema>>,
  Expect<Proof<CommandDeltaEvent, typeof commandDeltaEventSchema>>,
  Expect<Proof<DeltaEvent, typeof deltaEventSchema>>,
  Expect<Proof<SessionState, typeof sessionStateSchema>>,
  Expect<Proof<Capabilities, typeof capabilitiesSchema>>,
  Expect<Proof<SessionOption, typeof sessionOptionSchema>>,
  Expect<Proof<Draft, typeof draftSchema>>,
  Expect<Proof<QueuedDraft, typeof queuedDraftSchema>>,
  Expect<Proof<UserMessageEvent, typeof userMessageEventSchema>>,
  Expect<Proof<SessionInfo, typeof sessionInfoSchema>>,
  Expect<Proof<OpenBlock, typeof openBlockSchema>>,
  Expect<Proof<OpenToolOutput, typeof openToolOutputSchema>>,
  Expect<Proof<OpenState, typeof openStateSchema>>,
  Expect<Proof<SegmentEnd, typeof segmentEndSchema>>,
  Expect<Proof<SessionEvent, typeof sessionEventSchema>>,
  Expect<Proof<SessionFrame, typeof sessionFrameSchema>>,
  Expect<Proof<RunState, typeof runStateSchema>>,
  Expect<Proof<ApiOutputFormat, typeof apiOutputFormatSchema>>,
  Expect<Proof<ApiRunDelta, typeof apiRunDeltaSchema>>,
  Expect<Proof<ApiLogged, typeof apiLoggedSchema>>,
  Expect<Proof<ApiClock, typeof apiClockSchema>>,
  Expect<Proof<ApiStepStart, typeof apiStepStartSchema>>,
  Expect<Proof<ApiToolInput, typeof apiToolInputSchema>>,
  Expect<Proof<ApiToolOutput, typeof apiToolOutputSchema>>,
  Expect<Proof<ApiCommandDelta, typeof apiCommandDeltaSchema>>,
  Expect<Proof<ApiRunEnd, typeof apiRunEndSchema>>,
  Expect<Proof<ApiSnapshot, typeof apiSnapshotSchema>>,
  Expect<Proof<ApiLive, typeof apiLiveSchema>>,
  Expect<Proof<ApiSession, typeof apiSessionSchema>>,
  Expect<Proof<ApiReset, typeof apiResetSchema>>,
]
