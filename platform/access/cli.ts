// The pair and devices commands of the host (sign-in spec 5.4). No device is
// signed in at the first start, so the first pairing comes from here. The
// same commands are the way back when the owner removed or lost each device.
//
//   agents pair [--runner]
//   agents devices list
//   agents devices remove <id>
//
// They read and write Postgres directly, as the store commands do, with no
// HTTP call and no credential: a person who can run them can read the
// database already. The pairing code goes to the terminal of the owner one
// time, in the answer of the command, and nowhere else: no log, no file.
//
// platform/cli.ts runs them.

import { renderUnicodeCompact } from "uqr"

import { listCredentials, removeCredential } from "../db/access"
import { CREDENTIAL_IDLE_LIMIT_MS } from "./credential"
import { createPairing, formatPairingCode } from "./pairing"

import type { AccessListRow } from "../db/access"
import type { Db } from "../db/pool"

export const pairUsage = "Usage: agents pair [--runner]"

export const devicesUsage = `Usage:
  agents devices list
  agents devices remove <id>`

/** The outcome of one command: the text to print and the exit code. */
export type AccessCommandResult = { output: string; code: 0 | 1 }

type Deps = { db: Db; now?: () => Date }

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A time for the terminal, in UTC to the minute: `2026-12-22 17:40 UTC`. */
function timeOf(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`
}

/**
 * `agents pair`: makes a pairing and prints its link, its code and a QR code
 * of the link. The code sits in the fragment of the link, which a browser
 * does not send to the server.
 */
export async function runPairCommand(
  args: readonly string[],
  deps: Deps & { origin: string },
): Promise<AccessCommandResult> {
  const runner = args.length === 1 && args[0] === "--runner"
  if (args.length > 0 && !runner) return { output: pairUsage, code: 1 }
  const kind = runner ? "runner" : "device"
  const now = deps.now?.() ?? new Date()
  const pairing = await createPairing(deps.db, {
    kind,
    createdBy: null,
    now,
  })
  const link = new URL("/pair", deps.origin)
  link.hash = pairing.code
  const what = runner
    ? "Give the link, or the hub URL and the code, to the runner that pairs."
    : "Open the link on the new device, or type the code in its sign-in page."
  const output = [
    `A pairing for a ${kind}. It works one time and ends at ${timeOf(pairing.expiresAt)}.`,
    what,
    "",
    `  ${link.href}`,
    "",
    `  Code: ${formatPairingCode(pairing.code)}`,
    "",
    renderUnicodeCompact(link.href, { border: 2 }),
  ].join("\n")
  return { output, code: 0 }
}

function expired(row: AccessListRow, now: Date): boolean {
  const lastUse = row.lastUsedAt ?? row.createdAt
  return now.getTime() - lastUse.getTime() >= CREDENTIAL_IDLE_LIMIT_MS
}

/** One line of the access list. It holds metadata only, never a digest. */
function rowLine(row: AccessListRow, now: Date): string {
  return [
    row.id,
    row.kind,
    row.name,
    row.client,
    `made ${timeOf(row.createdAt)}`,
    row.lastUsedAt === null ? "never used" : `used ${timeOf(row.lastUsedAt)}`,
    row.lastAddress ?? "-",
    ...(expired(row, now) ? ["Expired"] : []),
  ].join("\t")
}

/** `agents devices list` and `agents devices remove <id>`. */
export async function runDevicesCommand(
  args: readonly string[],
  deps: Deps,
): Promise<AccessCommandResult> {
  const [command, id, ...rest] = args
  if (command === "list" && id === undefined) {
    const rows = await listCredentials(deps.db)
    if (rows.length === 0) {
      return {
        output: "No paired devices or runners. Make a pairing: agents pair",
        code: 0,
      }
    }
    const now = deps.now?.() ?? new Date()
    return { output: rows.map((row) => rowLine(row, now)).join("\n"), code: 0 }
  }
  if (command === "remove" && id !== undefined && rest.length === 0) {
    if (!uuidPattern.test(id)) {
      return { output: `Not the id of a device or a runner: ${id}`, code: 1 }
    }
    const removed = await removeCredential(deps.db, id)
    if (removed === null) {
      return { output: `No device or runner has the id ${id}.`, code: 1 }
    }
    return {
      output: `Removed the ${removed.kind} ${removed.name} (${id}).`,
      code: 0,
    }
  }
  return { output: devicesUsage, code: 1 }
}
