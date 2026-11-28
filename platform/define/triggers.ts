import type { z } from "zod"

export type ScheduleOptions = {
  // Five fields: minute, hour, day of month, month, day of week.
  cron: string
  // An IANA time zone, for example "Europe/Berlin".
  timeZone: string
  // How long after a missed slot a run may still start, like "30m", "12h", "2d".
  catchUp: string
}

export type ScheduleTrigger = Readonly<{
  kind: "schedule"
  cron: string
  timeZone: string
  catchUp: string
  catchUpMs: number
}>

export type WebhookOptions = {
  // Checks the body before a run starts (spec 12: input from outside).
  input?: z.ZodType
  signatureHeader?: string
  deliveryIdHeader?: string
}

export type WebhookTrigger = Readonly<{
  kind: "webhook"
  input?: z.ZodType
  signatureHeader: string
  deliveryIdHeader: string
}>

export type ManualInput = { label: string; required: boolean }

export type ManualTrigger = Readonly<{
  kind: "manual"
  input?: ManualInput
}>

export type Trigger = ScheduleTrigger | WebhookTrigger | ManualTrigger

const durationUnits: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
}

export function parseDuration(text: string): number | null {
  const match = /^([1-9][0-9]*)([mhd])$/.exec(text)
  if (!match) return null
  return Number(match[1]) * (durationUnits[match[2] ?? ""] ?? 0)
}

const cronFields: readonly { name: string; min: number; max: number }[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day of week", min: 0, max: 7 },
]

// A light check of the shape. The queue does the real parse in T20.
function cronProblem(cron: string): string | null {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== cronFields.length) {
    return "it needs 5 fields separated by spaces"
  }
  for (const [index, part] of parts.entries()) {
    const field = cronFields[index]
    if (!field) continue
    for (const item of part.split(",")) {
      const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/([1-9]\d*))?$/.exec(item)
      if (!match) return `${field.name} "${item}" is not valid`
      const [, , from, to, step] = match
      if (step !== undefined && from === undefined && match[1] !== "*") {
        return `${field.name} "${item}" is not valid`
      }
      for (const value of [from, to]) {
        if (value === undefined) continue
        const number = Number(value)
        if (number < field.min || number > field.max) {
          return `${field.name} ${number} is outside ${field.min}-${field.max}`
        }
      }
      if (from !== undefined && to !== undefined && Number(from) > Number(to)) {
        return `${field.name} range "${item}" runs backwards`
      }
    }
  }
  return null
}

function isTimeZone(timeZone: string): boolean {
  if (timeZone === "UTC") return true
  if (Intl.supportedValuesOf("timeZone").includes(timeZone)) return true
  // supportedValuesOf lists canonical names only, so "Etc/UTC" and links
  // need the constructor as a second check.
  try {
    new Intl.DateTimeFormat("en-US", { timeZone })
    return true
  } catch {
    return false
  }
}

function invalid(builder: string, field: string, reason: string): Error {
  return new Error(`Invalid ${builder} trigger, field ${field}: ${reason}`)
}

export function schedule(options: ScheduleOptions): ScheduleTrigger {
  const problem = cronProblem(options.cron)
  if (problem) throw invalid("schedule", "cron", problem)
  if (!isTimeZone(options.timeZone)) {
    throw invalid(
      "schedule",
      "timeZone",
      `"${options.timeZone}" is not an IANA time zone`
    )
  }
  const catchUpMs = parseDuration(options.catchUp)
  if (catchUpMs === null) {
    throw invalid(
      "schedule",
      "catchUp",
      `"${options.catchUp}" must be a positive number and m, h or d, like "30m"`
    )
  }
  return Object.freeze({
    kind: "schedule",
    cron: options.cron.trim().split(/\s+/).join(" "),
    timeZone: options.timeZone,
    catchUp: options.catchUp,
    catchUpMs,
  })
}

// The secret is config.webhookSecrets[agent.id], from WEBHOOK_SECRET_<AGENT_ID>.
export function webhook(options: WebhookOptions = {}): WebhookTrigger {
  const signatureHeader = options.signatureHeader ?? "x-signature-256"
  const deliveryIdHeader = options.deliveryIdHeader ?? "x-delivery-id"
  return Object.freeze({
    kind: "webhook",
    input: options.input,
    signatureHeader: signatureHeader.toLowerCase(),
    deliveryIdHeader: deliveryIdHeader.toLowerCase(),
  })
}

export function manual(options: { input?: ManualInput } = {}): ManualTrigger {
  if (options.input && options.input.label.trim() === "") {
    throw invalid("manual", "input.label", "it must not be empty")
  }
  return Object.freeze({ kind: "manual", input: options.input })
}
