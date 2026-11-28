// Plain types only. The web app imports this file with `import type`, so
// nothing here may pull in server code.

// The one shape of every error body (spec 5.14).
export type ApiErrorCode =
  | "bad_request"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "method_not_allowed"
  | "unsupported_media_type"
  | "internal"

export type ApiError = { error: { code: ApiErrorCode; message: string } }

export type ApiTrigger =
  | {
      kind: "schedule"
      cron: string
      timeZone: string
      catchUp: string
      catchUpMs: number
    }
  | {
      kind: "webhook"
      signatureHeader: string
      deliveryIdHeader: string
      // The body schema stays on the server. The UI only needs to know that
      // the webhook checks one.
      checksInput: boolean
    }
  | {
      kind: "manual"
      input: { label: string; required: boolean } | null
    }

export type ApiTool = {
  // The `server.tool` form, never the SDK form.
  name: string
  description: string
  effect: "read" | "write"
}

export type ApiAtBudget = "ask" | "queue"

type ApiAgentBase = {
  kind: "agent"
  id: string
  description: string
  model: string
  triggers: ApiTrigger[]
  tools: ApiTool[]
  // The rule of each tool by name, after the defaults of spec 5.7.
  policy: Record<string, "auto" | "ask">
  limits: { maxTurns: number }
}

export type ApiAgent = ApiAgentBase &
  (
    | { pool: "plan"; budget: { usdPerWeek: number; atBudget: ApiAtBudget } }
    | { pool: "api"; budget: { usdPerMonth: number; atBudget: ApiAtBudget } }
  )

export type ApiPlaceholder = {
  kind: "placeholder"
  id: string
  description: string
  // Place in the build order, starting at 1.
  order: number
}

export type ApiAgentEntry = ApiAgent | ApiPlaceholder

export type AgentListResponse = { agents: ApiAgentEntry[] }
export type AgentResponse = ApiAgentEntry

export type ApiJson =
  null | boolean | number | string | ApiJson[] | { [key: string]: ApiJson }

export type ApiRunState =
  "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled"

export type ApiTokens = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  thinkingTokens: number
}

export type ApiRun = {
  id: string
  agentId: string
  // Counts up for each agent.
  number: number
  state: ApiRunState
  trigger: {
    kind: "schedule" | "webhook" | "manual" | "retry"
    detail: ApiJson | null
  }
  retryOf: string | null
  input: ApiJson | null
  title: string
  pool: "plan" | "api"
  resultSentence: string | null
  foldLabel: string | null
  // The failed step of a failed run, or null when it failed before step 1.
  failedStep: number | null
  failureMessage: string | null
  // The cost is an estimate (spec risk R8).
  costUsd: number
  tokens: ApiTokens
  // ISO 8601, in UTC.
  createdAt: string
  startedAt: string | null
  endedAt: string | null
}

export type ApiStep = {
  step: number
  kind: "text" | "thinking" | "tool"
  status: "running" | "done" | "error" | "dropped" | "stopped"
  toolName: string | null
  toolUseId: string | null
  durationMs: number | null
  tokens: ApiTokens | null
  costUsd: number | null
}

// POST /api/runs. `input` is the text of the input of the manual trigger.
export type StartRunRequest = { agentId: string; input?: string }
// POST /api/agents/:id/runs.
export type StartAgentRunRequest = { input?: string }
export type RunResponse = { run: ApiRun }
export type RunDetailResponse = { run: ApiRun; steps: ApiStep[] }
// `nextCursor` is the `before` value of the next page, null on the last page.
export type RunListResponse = { runs: ApiRun[]; nextCursor: number | null }
