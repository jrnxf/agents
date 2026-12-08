// `agents model-picks [--days 30]` (model pick spec 9): per model, the runs
// that a pick started, with their fallbacks, overrides, mean cost, the share
// that succeeded and, for tickets, the share merged on the first attempt.

import { modelPickReport, type ModelPickReportRow } from "../db/model-picks"

import type { Db } from "../db/pool"

export const modelPicksUsage = "Usage: agents model-picks [--days N]"

const defaultDays = 30
const dayMs = 24 * 60 * 60 * 1000

export type ModelPicksCommandResult = { output: string; code: 0 | 1 }

function share(part: number, whole: number): string {
  return whole === 0 ? "-" : `${Math.round((part / whole) * 100)}%`
}

function line(cells: readonly string[], widths: readonly number[]): string {
  return cells
    .map((cell, index) =>
      index === 0
        ? cell.padEnd(widths[index] ?? 0)
        : cell.padStart(widths[index] ?? 0),
    )
    .join("  ")
    .trimEnd()
}

/** The report as a table, one line per model. */
export function formatModelPickReport(
  rows: readonly ModelPickReportRow[],
  days: number,
): string {
  if (rows.length === 0) {
    return `No runs started from a model pick in the last ${days} days.`
  }
  const head = [
    "model",
    "runs",
    "fallbacks",
    "overrides",
    "mean cost",
    "succeeded",
    "first-attempt merge",
  ]
  const body = rows.map((row) => [
    row.model,
    String(row.runs),
    String(row.fallbacks),
    String(row.overrides),
    `$${row.meanUsd.toFixed(2)}`,
    share(row.succeeded, row.runs),
    share(row.firstMerges, row.ticketRuns),
  ])
  const widths = head.map((_, index) =>
    Math.max(...[head, ...body].map((cells) => (cells[index] ?? "").length)),
  )
  return [
    `Runs from a model pick in the last ${days} days:`,
    line(head, widths),
    ...body.map((cells) => line(cells, widths)),
  ].join("\n")
}

export async function runModelPicksCommand(
  args: readonly string[],
  deps: { db: Db; now?: Date },
): Promise<ModelPicksCommandResult> {
  let days = defaultDays
  if (args.length > 0) {
    const [flag, value, ...extra] = args
    const parsed = Number(value)
    if (
      flag !== "--days" ||
      extra.length > 0 ||
      !Number.isInteger(parsed) ||
      parsed < 1 ||
      parsed > 3650
    ) {
      return { output: modelPicksUsage, code: 1 }
    }
    days = parsed
  }
  const now = deps.now ?? new Date()
  const rows = await modelPickReport(
    deps.db,
    new Date(now.getTime() - days * dayMs),
  )
  return { output: formatModelPickReport(rows, days), code: 0 }
}
