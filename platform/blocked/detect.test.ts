import { describe, expect, test } from "bun:test"

import { bashBlock, egressRefusals } from "./detect"

import type { EgressLogLine } from "../sandbox/egress"

const failed = (command: string, output: string) =>
  bashBlock({ command, output, isError: true, toolUseId: "toolu_1" })

describe("bashBlock", () => {
  // Bug: a command that is not in the image is missing from the blocked
  // report.
  test("names the missing command from the shell line", () => {
    expect(
      [
        failed(
          "python3 -c 'print(1)'",
          "Exit code 127\n/bin/bash: line 1: python3: command not found",
        ),
        failed("bunx tsc", "Exit code 127\nsh: 1: bunx: not found"),
        failed(
          "cat log | rg error",
          "Exit code 127\n/bin/bash: line 1: rg: command not found",
        ),
        failed("FOO=1 pgrep -f x", "Exit code 127"),
      ].map((block) => block?.kind === "missing_command" && block.subject),
    ).toEqual(["python3", "bunx", "rg", "pgrep"])
  })

  test("leaves other exits alone, and marks 137 as a kill to check", () => {
    expect(failed("bun test", "Exit code 1\n3 fail")).toBeNull()
    expect(
      bashBlock({
        command: "python3",
        output: "python3: command not found",
        isError: false,
        toolUseId: "toolu_1",
      }),
    ).toBeNull()
    expect(failed("bun run build", "Killed\nExit code 137")).toEqual({
      kind: "killed",
      subject: "bun",
      toolUseId: "toolu_1",
    })
  })
})

// Bug: a refused host is missing from the blocked report.
test("egressRefusals keeps only the refused requests", () => {
  const line = (
    authority: string,
    code: number,
    details: string,
  ): EgressLogLine => ({
    time: "2026-12-14T10:00:00.000Z",
    method: "CONNECT",
    authority,
    code,
    details,
    upstream: null,
    sent: 0,
    received: 0,
    ms: 1,
  })
  const refused = egressRefusals([
    line("registry.npmjs.org:443", 200, "via_upstream"),
    line("pypi.org:443", 404, "route_not_found"),
    line("localhost:443", 503, "dns_resolution_failure{address_denied}"),
    line("api.anthropic.com:443", 403, "direct_response"),
    line("slow.example.com:443", 503, "upstream_reset_before_response_started"),
  ])
  expect(refused.map((block) => block.subject)).toEqual([
    "pypi.org:443",
    "localhost:443",
    "api.anthropic.com:443",
  ])
})
