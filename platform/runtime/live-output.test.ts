import { describe, expect, test } from "bun:test"

import { matchCall, unquoteShell } from "./live-output"

// The shell string that `claude` 2.1.332 gave the command prefix for the
// tick loop of tests/fixtures/sdk/sandbox-builtins.jsonl, from the live run
// of scripts/record-sandbox.ts.
const tickShell = String.raw`source /work/.claude-config/shell-snapshots/snapshot-bash-1.sh 2>/dev/null || true && { \builtin shopt -u extglob 2>/dev/null || true; } && eval 'bun -e '"'"'for (let i = 1; i <= 12; i++) { console.log("tick " + i); await Bun.sleep(1000) }'"'"'' < /dev/null && pwd -P >| /tmp/claude-1-cwd`
const tick = `bun -e 'for (let i = 1; i <= 12; i++) { console.log("tick " + i); await Bun.sleep(1000) }'`

// Bug: the follower showed the output of one command under another call,
// when two Bash calls ran at the same time (M4 8, E2).
describe("the call of a live output file", () => {
  const calls = [
    { toolUseId: "a", command: "bun test", at: 1 },
    { toolUseId: "b", command: tick, at: 2 },
  ]

  test("the command in its quoted form finds its call", () => {
    expect(unquoteShell(tickShell)).toContain(tick)
    expect(matchCall(tickShell, calls)).toBe("b")
  })

  test("a string that holds no open command finds no call, unless one call is open and may take it", () => {
    const other = "eval 'ls -1' && pwd -P"
    expect(matchCall(other, calls, true)).toBeUndefined()
    expect(matchCall(other, calls.slice(0, 1))).toBeUndefined()
    expect(matchCall(other, calls.slice(0, 1), true)).toBe("a")
  })

  test("two open calls with the same command: the older one takes the file", () => {
    const twins = [
      { toolUseId: "late", command: "bun test", at: 5 },
      { toolUseId: "early", command: "bun test", at: 3 },
    ]
    expect(matchCall("eval 'bun test' && pwd -P", twins)).toBe("early")
  })

  test("ANSI-C and double quotes come out", () => {
    expect(unquoteShell(String.raw`echo $'a\nb' "c\"d" e\ f`)).toBe(
      'echo a\nb c"d e f'
    )
  })
})
