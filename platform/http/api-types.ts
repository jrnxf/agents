// Plain types only. The web app imports this file with `import type`, so
// nothing here may pull in server code.

// The one shape of every error body (spec 5.14).
export type ApiErrorCode =
  | "bad_request"
  | "forbidden"
  | "not_found"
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
