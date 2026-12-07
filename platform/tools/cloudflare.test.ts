import { afterEach, describe, expect, test } from "bun:test"

import { createToolCaller, memoryLedger, prepareCall } from "../runtime/ledger"
import { createBuildLogTool, type BuildLogToolOptions } from "./cloudflare"
import { memoryStore } from "./kv"
import {
  cursorOf,
  pagedLog,
  startFakeCloudflare,
  type FakeBuild,
  type FakeCloudflare,
} from "@/tests/support/fake-cloudflare"

import type { ToolContext } from "../define"

const accountId = "0123456789abcdef0123456789abcdef"
const token = "made-up-builds-token"
const buildId = "11111111-2222-4333-8444-555555555555"

const context: ToolContext = {
  run: { id: "run-1" },
  agent: { id: "watcher" },
  toolCall: { id: "call-1" },
  store: memoryStore(),
}

let server: FakeCloudflare | undefined

afterEach(async () => {
  await server?.stop()
  server = undefined
})

// A fake API with one failed build, and the tool that reads from it.
function setUp(log: FakeBuild["log"]) {
  server = startFakeCloudflare({
    accountId,
    token,
    builds: { [buildId]: { status: "stopped", outcome: "fail", log } },
  })
  const tool = createBuildLogTool({
    config: () => ({ accountId, token }),
    baseUrl: server.baseUrl,
  })
  const read = () => tool.handler({ buildId }, context)
  return { server, tool, read }
}

// One call as the runners make it: the text that the model gets, and the
// failure of the run when the call fails it.
async function callAsModel(options: BuildLogToolOptions, input: unknown) {
  const tool = createBuildLogTool(options)
  const prepared = prepareCall({ policy: {} }, tool, "call-1", input)
  if ("error" in prepared) {
    return { text: prepared.error, isError: true, failure: null }
  }
  const caller = createToolCaller({
    ledger: memoryLedger(),
    run: { id: "run-1" },
    agent: { id: "watcher" },
  })
  return await caller(prepared.call)
}

// The log text of a result: everything after the header lines.
function logOf(result: string): string {
  return result.slice(result.indexOf("\n\n") + 2)
}

function numbered(prefix: string, count: number): string[] {
  return Array.from(
    { length: count },
    (_, at) => `${prefix} ${String(at).padStart(4, "0")} ${"x".repeat(70)}`,
  )
}

describe("cloudflare.build_log", () => {
  // Bug: the diagnosis reads the first page of a long log and misses the error
  // at its end, or the result is so large that the model gets nothing.
  test("gives the state of the build and the end of a log of two pages", async () => {
    const first = numbered("install", 1027)
    const last = [...numbered("compile", 100), "error: the build failed"]
    const { server, read } = setUp(pagedLog([first, last]))

    const result = await read()

    expect(result).toContain("status stopped, outcome fail")
    // The end of the log, across the page break, and not its start.
    expect(logOf(result)).toBe([...first, ...last].join("\n").slice(-20_000))
    expect(result).toContain("only the last 20000 characters")
    expect(result.length).toBeLessThanOrEqual(30_000)
    // `truncated` ends the log, although the answer still holds a cursor.
    expect(result).not.toContain("Stopped before the end")
    const path = `/client/v4/accounts/${accountId}/builds/builds/${buildId}`
    expect(server.requests).toEqual([
      { path, cursor: null },
      { path: `${path}/logs`, cursor: null },
      { path: `${path}/logs`, cursor: cursorOf(1) },
    ])
  })

  // Bug: an empty answer gives no reason, so the model guesses at the failure.
  test("says that a build has no log lines", async () => {
    const { read } = setUp(pagedLog([[]]))

    expect(await read()).toContain("The log of this build holds no lines.")
  })

  // Bug: color codes, links and cursor moves of the build reach the model and
  // the result that the owner reads.
  test("removes the terminal control codes of the log", async () => {
    const { read } = setUp(
      pagedLog([
        [
          "\u001b[31merror\u001b[0m: the build failed\r",
          "\u001b]8;;https://example.com\u0007the docs\u001b]8;;\u0007",
        ],
        ["\u001b[2K\u001b[1Gdone"],
      ]),
    )

    expect(logOf(await read())).toBe("error: the build failed\nthe docs\ndone")
  })

  // Bug: the cut sends half of a two-part character to the model.
  test("starts the cut after a whole character", async () => {
    // The cut at 20 000 characters falls between the two halves of the sign.
    const { read } = setUp(pagedLog([[`ab🚀${"x".repeat(19_999)}`]]))

    expect(logOf(await read())).toBe("x".repeat(19_999))
  })

  // Bug: a log that says that more lines wait, and never ends, holds the run in
  // a loop.
  test.each<[string, FakeBuild["log"], string, number, string]>([
    [
      "a page with no line",
      (cursor) => ({
        lines: cursor === null ? ["read 1"] : [],
        truncated: true,
        cursor: `after ${cursor}`,
      }),
      "a page came back with no line",
      2,
      "read 1",
    ],
    [
      "a cursor that came before",
      (cursor) => ({
        lines: [cursor === null ? "read 1" : "read 2"],
        truncated: true,
        cursor: "same",
      }),
      "Cloudflare gave a cursor a second time",
      2,
      "read 2",
    ],
    [
      "an answer with no cursor",
      () => ({ lines: ["read 1"], truncated: true }),
      "Cloudflare gave no cursor for the next page",
      1,
      "read 1",
    ],
    [
      "a log of more than 20 pages",
      (cursor) => {
        const page = cursor === null ? 1 : Number(cursor) + 1
        return {
          lines: [`read ${page}`],
          truncated: true,
          cursor: String(page),
        }
      },
      "the tool reads 20 pages at most",
      20,
      "read 20",
    ],
  ])("stops at %s and says so", async (_, log, reason, pages, lastLine) => {
    const { server, read } = setUp(log)

    const result = await read()

    expect(result).toContain(`Stopped before the end of the log: ${reason}.`)
    expect(logOf(result).split("\n").at(-1)).toBe(lastLine)
    // One request for the build, then the pages.
    expect(server.requests).toHaveLength(1 + pages)
  })

  const oneLine = pagedLog([["error: no entry"]])
  const unreadable: FakeBuild["log"] = () => ({
    lines: [42 as unknown as string],
  })

  // Bug: an API error fails the run, shows the token, or reads as no sentence.
  // The fake server repeats the token in the message of its 403 answer.
  test.each<[string, string, string, FakeBuild["log"], string]>([
    ["a refused token", "wrong-made-up-token", buildId, oneLine, "HTTP 403"],
    [
      "an unknown build",
      token,
      "99999999-2222-4333-8444-555555555555",
      oneLine,
      "HTTP 404",
    ],
    ["an answer of another shape", token, buildId, unreadable, "cannot read"],
  ])(
    "gives the model %s as an error with no token, and the run goes on",
    async (_, sent, id, log, expected) => {
      const { server } = setUp(log)

      const result = await callAsModel(
        {
          config: () => ({ accountId, token: sent }),
          baseUrl: server.baseUrl,
        },
        { buildId: id },
      )

      expect(result).toMatchObject({ isError: true, failure: null })
      expect(result.text).toContain(expected)
      expect(result.text).not.toContain(sent)
    },
  )

  // Bug: the owner cannot see which variable to set.
  test("names the variables when the token is not set", async () => {
    const result = await callAsModel({ config: () => undefined }, { buildId })

    expect(result).toMatchObject({ isError: true, failure: null })
    expect(result.text).toContain("CLOUDFLARE_BUILDS_READ_TOKEN")
    expect(result.text).toContain("CLOUDFLARE_ACCOUNT_ID")
  })

  // Bug: text from a stranger leads the model to send an id with a path, which
  // takes the token to another route of the API.
  test("sends no request for a build id that is not a UUID", async () => {
    const { server } = setUp(oneLine)

    const result = await callAsModel(
      { config: () => ({ accountId, token }), baseUrl: server.baseUrl },
      { buildId: `../triggers/${buildId}` },
    )

    expect(result.isError).toBe(true)
    expect(server.requests).toEqual([])
  })
})
