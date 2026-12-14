// `agents blocked [--days 30] [--kind <kind>]` (blocked attempts spec): what
// blocked the runs most, one line for each kind and subject.

import { parseArgs } from "node:util"

import {
  blockedReport,
  type BlockedReportKind,
  type BlockedReportRow,
} from "../db/blocked-attempts"
import { blockedKinds } from "./detect"

import type { Db } from "../db/pool"

const reportKinds: readonly BlockedReportKind[] = [
  ...blockedKinds,
  "owner_denied",
]

export const blockedUsage = `Usage: agents blocked [--days N] [--kind <kind>]

Kinds: ${reportKinds.join(", ")}`

const defaultDays = 30
const minuteMs = 60 * 1000
const dayMs = 24 * 60 * minuteMs

export type BlockedCommandResult = { output: string; code: 0 | 1 }

/** The time since a moment, as `12s`, `18m`, `5h` or `2d`. */
function ago(then: Date, now: Date): string {
  const ms = Math.max(0, now.getTime() - then.getTime())
  if (ms < minuteMs) return `${Math.floor(ms / 1000)}s`
  if (ms < 60 * minuteMs) return `${Math.floor(ms / minuteMs)}m`
  if (ms < dayMs) return `${Math.floor(ms / (60 * minuteMs))}h`
  return `${Math.floor(ms / dayMs)}d`
}

function line(cells: readonly string[], widths: readonly number[]): string {
  return cells
    .map((cell, index) =>
      index < 2
        ? cell.padEnd(widths[index] ?? 0)
        : cell.padStart(widths[index] ?? 0),
    )
    .join("  ")
    .trimEnd()
}

/** The report as a table, one line for each kind and subject. */
export function formatBlockedReport(
  rows: readonly BlockedReportRow[],
  days: number,
  now: Date,
): string {
  if (rows.length === 0) return `No blocked attempts in the last ${days}d.`
  const head = ["kind", "subject", "runs", "hits", "last"]
  const body = rows.map((row) => [
    row.kind,
    row.subject,
    String(row.runs),
    String(row.hits),
    ago(row.last, now),
  ])
  const widths = head.map((_, index) =>
    Math.max(...[head, ...body].map((cells) => (cells[index] ?? "").length)),
  )
  const hits = rows.reduce((sum, row) => sum + row.hits, 0)
  return [
    `Blocked attempts of the last ${days}d: ${hits} ${hits === 1 ? "hit" : "hits"}`,
    "",
    line(head, widths),
    ...body.map((cells) => line(cells, widths)),
  ].join("\n")
}

export async function runBlockedCommand(
  args: readonly string[],
  deps: { db: Db; now?: Date },
): Promise<BlockedCommandResult> {
  let values: { days?: string; kind?: string }
  try {
    ;({ values } = parseArgs({
      args: [...args],
      options: { days: { type: "string" }, kind: { type: "string" } },
      allowPositionals: false,
    }))
  } catch {
    return { output: blockedUsage, code: 1 }
  }
  const days = values.days === undefined ? defaultDays : Number(values.days)
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    return { output: blockedUsage, code: 1 }
  }
  const kind = reportKinds.find((name) => name === values.kind)
  if (values.kind !== undefined && kind === undefined) {
    return { output: blockedUsage, code: 1 }
  }
  const now = deps.now ?? new Date()
  const rows = await blockedReport(
    deps.db,
    new Date(now.getTime() - days * dayMs),
    kind,
  )
  return { output: formatBlockedReport(rows, days, now), code: 0 }
}
