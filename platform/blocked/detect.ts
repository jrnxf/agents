// The blocks of a run (docs/specs/blocked-attempts/spec.md): a command that
// the image lacks, a host that the egress proxy refused, a call that the
// policy denied, a command that the memory limit killed. Pure functions, so
// `bun test` covers them with no service.

import type { EgressLogLine } from "../sandbox/egress"

export const blockedKinds = [
  "missing_command",
  "network_refused",
  "policy_denied",
  "memory_kill",
] as const

export type BlockedKind = (typeof blockedKinds)[number]

/** One block, as the service records it. */
export type BlockedAttempt = {
  kind: BlockedKind
  subject: string
  detail: string | null
  toolUseId: string | null
}

const detailLimit = 300

/** A detail cut to the size that the table keeps. */
export function shortDetail(text: string | null): string | null {
  if (text === null) return null
  const line = text.trim()
  if (line === "") return null
  return line.length > detailLimit ? `${line.slice(0, detailLimit - 1)}…` : line
}

// `claude` writes `Exit code N` as the first or the last line of the result
// of a failed command (chat/client/builtin-steps.ts).
const exitFirst = /^Exit code (-?\d+)(?:\n|$)/
const exitLast = /(?:^|\n)Exit code (-?\d+)$/

/** The exit code of a failed Bash result, or null when it says none. */
export function bashExitCode(output: string): number | null {
  const exit = exitFirst.exec(output) ?? exitLast.exec(output)
  return exit === null ? null : Number(exit[1])
}

// bash: `bash: line 1: python3: command not found`. dash (sh):
// `sh: 1: bunx: not found`. zsh: `zsh: command not found: rg`. env:
// `env: 'node': No such file or directory`.
const notFound = [
  /(?:^|\n)[^\n]*?:\s*([^\s:]+): command not found/,
  /(?:^|\n)[^\n]*?:\s*\d+:\s*([^\s:]+): not found/,
  /(?:^|\n)[^\n]*command not found: (\S+)/,
  /(?:^|\n)env: '?([^\s':]+)'?: No such file or directory/,
]

/** The first word of a command that is not an assignment or a wrapper. */
export function commandWord(command: string): string | null {
  const words = command.trim().split(/\s+/)
  for (const word of words) {
    if (word === "") continue
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue
    if (["sudo", "env", "time", "exec", "nohup", "command"].includes(word)) {
      continue
    }
    return word.replace(/^['"(]+|['");&|]+$/g, "") || null
  }
  return null
}

/**
 * The block of a failed Bash call: exit code 127 is a missing command, and
 * exit code 137 is a kill (a memory kill only when the memory counts of the
 * sandbox rose, which the caller checks). Null for any other result.
 */
export function bashBlock(call: {
  command: string
  output: string
  isError: boolean
  toolUseId: string
}):
  | (BlockedAttempt & { kind: "missing_command" })
  | { kind: "killed"; subject: string; toolUseId: string }
  | null {
  if (!call.isError) return null
  const code = bashExitCode(call.output)
  if (code === 127) {
    for (const pattern of notFound) {
      const match = pattern.exec(call.output)
      if (match?.[1] !== undefined) {
        const line = call.output
          .split("\n")
          .find((text) => text.includes(match[1] ?? ""))
        return {
          kind: "missing_command",
          subject: match[1],
          detail: shortDetail(line ?? null),
          toolUseId: call.toolUseId,
        }
      }
    }
    return {
      kind: "missing_command",
      subject: commandWord(call.command) ?? "(unknown)",
      detail: shortDetail(call.output.replace(exitFirst, "")),
      toolUseId: call.toolUseId,
    }
  }
  if (code === 137) {
    return {
      kind: "killed",
      subject: commandWord(call.command) ?? "(unknown)",
      toolUseId: call.toolUseId,
    }
  }
  return null
}

/**
 * The refused requests of an egress log: a host off the list, an IP address
 * or a wrong port (`route_not_found`), a private address (`address_denied`),
 * or the model API (403). An allowed request, and a 503 for a host that did
 * not answer, are not blocks.
 */
export function egressRefusals(
  lines: readonly EgressLogLine[],
): BlockedAttempt[] {
  const refused: BlockedAttempt[] = []
  for (const line of lines) {
    const details = line.details ?? ""
    const block =
      details === "route_not_found" ||
      details.includes("address_denied") ||
      line.code === 403
    if (!block) continue
    refused.push({
      kind: "network_refused",
      subject: line.authority ?? "(unknown)",
      detail: shortDetail(details === "" ? String(line.code) : details),
      toolUseId: null,
    })
  }
  return refused
}
