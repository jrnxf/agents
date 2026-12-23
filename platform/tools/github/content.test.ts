import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"

import { createGitHubClient } from "../../github/app"
import {
  createToolCaller,
  memoryLedger,
  prepareCall,
} from "../../runtime/ledger"
import {
  createDiffTool,
  createJobLogTool,
  createLogReader,
  type GitHubContentToolOptions,
} from "./content"
import { startFakeGitHub, type FakeGitHub } from "@/tests/support/fake-github"
import {
  addContentRoutes,
  contentRepo,
  fakeCommit,
} from "@/tests/support/fake-github-content"

import type { AnyTool } from "../../define"

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 })
const app = { appId: 123456, privateKey: keys.privateKey }
const repo = contentRepo

let github: FakeGitHub
let options: GitHubContentToolOptions

beforeEach(() => {
  github = startFakeGitHub({ installed: [repo] })
  const client = createGitHubClient(app, { apiUrl: github.url })
  options = { client: () => client }
})

afterEach(() => github.stop())

// One call as the runners make it: the text that the model gets, and the
// failure of the run when the call fails it.
async function callAsModel(tool: AnyTool, input: unknown) {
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

// The parsed result of a call that must not be an error.
async function resultOf(tool: AnyTool, input: unknown) {
  const result = await callAsModel(tool, input)
  expect(result).toMatchObject({ isError: false, failure: null })
  // Criterion 63: no result holds the URL of a download or its signature.
  expect(result.text).not.toContain("sig=")
  expect(result.text.length).toBeLessThanOrEqual(30_000)
  return JSON.parse(result.text) as Record<string, unknown>
}

// The log of a job comes from the other host, as GitHub sends it.
function serveLog(body: () => Response) {
  github.route("actions/jobs/:id/logs", () =>
    Response.redirect(github.download(body), 302),
  )
}

// A body that sends part of a log, then breaks the connection.
function cutBody() {
  let sent = false
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!sent) {
        sent = true
        controller.enqueue(new TextEncoder().encode("part of the log\n"))
        return
      }
      // A turn later, so the first bytes leave before the break. Without it,
      // fetch rejects before the headers, and the case tests the catch in
      // `download` instead of the one in `withNewError`.
      await Bun.sleep(10)
      controller.error()
    },
  })
}

const readLog = (input: { find?: string } = {}) =>
  resultOf(createJobLogTool(options), { repo, jobId: 7, ...input })

// A log of more than 5 MB, with a color code on each line, and the same text
// with no code.
function longLog() {
  const raw: string[] = []
  const clean: string[] = []
  for (let at = 0; at < 70_000; at++) {
    const line = `2026-11-28T08:57:10Z step ${at} ${"x".repeat(50)}`
    raw.push(`\u001b[36;1m${line}\u001b[0m\r\n`)
    clean.push(`${line}\n`)
  }
  return { raw: raw.join(""), clean: clean.join("") }
}

describe("github.job_log", () => {
  // Bug: the diagnosis gets the start of a long log and misses the error at its
  // end, gets color codes, or gets a result so large that the model gets
  // nothing (criterion 64).
  test("gives the end of a log of 5 MB with no control codes, and marks the cut", async () => {
    const { raw, clean } = longLog()
    expect(raw.length).toBeGreaterThan(5_000_000)
    serveLog(() => new Response(raw))

    const result = await readLog()

    expect(result.log).toBe(clean.slice(-20_000))
    expect(result.note).toContain("only the last 20000 characters")
    expect(github.requests.at(-1)!.server).toBe("download")
  })

  // Bug: escapes in JSON make a result of a log with many quotes longer than
  // the model can take.
  test("keeps the result at 30 000 characters for a log of many quotes", async () => {
    serveLog(() => new Response('"\\\n'.repeat(20_000)))

    const result = await readLog()

    const log = result.log as string
    expect(log.length).toBeGreaterThan(14_000)
    expect('"\\\n'.repeat(20_000).endsWith(log)).toBe(true)
    expect(result.note).toContain(`last ${log.length} characters`)
  })

  // Bug: color codes, titles and cursor moves reach the model and the result
  // that the owner reads, also when a code or a line falls on two pieces of the
  // download.
  test("removes each terminal control code, however the download is cut", () => {
    const raw = [
      "\u001b[1;31mred\u001b[0m and \u001b[38;5;208morange\u001b[m",
      "\u001b]0;a window title\u0007after a title",
      "\u001b]8;;https://example.com\u001b\\a link\u001b]8;;\u001b\\",
      "\u001b(Bcharset \u001b7saved \u009b2Kcleared",
      "bell\u0007 back\u0008 nul\u0000 delete\u007f end\r",
      "a\ttab and a lone \u001b",
      "a rocket 🚀",
    ].join("\n")
    const clean = [
      "red and orange",
      "after a title",
      "a link",
      "charset saved cleared",
      "bell back nul delete end",
      "a\ttab and a lone ",
      "a rocket 🚀",
    ].join("\n")

    for (const size of [1, 7, raw.length]) {
      const reader = createLogReader()
      for (let at = 0; at < raw.length; at += size) {
        reader.write(raw.slice(at, at + size))
      }
      expect(reader.finish().text).toBe(clean)
    }
  })

  // Bug: a long line has its color code or one of its characters in two parts,
  // because the reader splits the line.
  test("splits a long line between its codes and its characters", () => {
    for (let before = 1_980; before <= 2_001; before++) {
      const reader = createLogReader()
      reader.write(`${"x".repeat(before)}\u001b[38;5;208m🚀end\n`)

      expect(reader.finish().text).toBe(`${"x".repeat(before)}🚀end\n`)
    }
  })

  // Bug: a link with a long URL, such as a signed one, lies across a split of a
  // long line, and its URL shows as text of the log.
  test.each([
    ["a bell", "\u0007"],
    ["a string end", "\u001b\\"],
  ])("hides a link across a split that ends with %s", (_, end) => {
    // The split falls before the link ends, also more than one time.
    for (const before of [1_000, 1_940, 1_999]) {
      for (const length of [100, 5_000]) {
        const url = `https://example.com/${"u".repeat(length)}`
        const link = `\u001b]8;;${url}${end}a link\u001b]8;;${end}`
        const reader = createLogReader()
        reader.write(`${"x".repeat(before)}${link} and more\nnext\n`)

        expect(reader.finish().text).toBe(
          `${"x".repeat(before)}a link and more\nnext\n`,
        )
      }
    }
  })

  // Bug: a log with a huge line, or with a match on every line, fills the
  // memory of the service.
  test.each<[string, string, string | undefined]>([
    ["many lines", `${"x".repeat(80)}\n`, undefined],
    ["one line with no end", "x", undefined],
    ["a match on every line", `a needle ${"x".repeat(80)}\n`, "needle"],
    ["no match", `${"x".repeat(80)}\n`, "needle"],
    ["one line with no end and no match", "x", "needle"],
  ])("holds a bounded part of a 5 MB log of %s", (_, unit, find) => {
    const chunk = unit.repeat(Math.ceil(65_536 / unit.length))
    const reader = createLogReader(find)
    let most = 0

    for (let read = 0; read < 5_000_000; read += chunk.length) {
      reader.write(chunk)
      most = Math.max(most, reader.held())
    }

    // Two times the result, the lines around a match and one open line.
    expect(most).toBeLessThanOrEqual(60_000)
    expect(reader.finish().text.length).toBeLessThanOrEqual(20_000)
  })

  const numbered = Array.from({ length: 40 }, (_, at) => `line ${at}`)

  // Bug: a search misses an error, gives the whole log, or repeats the lines
  // that two matches share.
  test("gives each line that holds the text, with 5 lines around it", async () => {
    const log = numbered.with(2, "an Error at the start")
    log[20] = "an Error in color"
    log[27] = "an Error close to it"
    const sent = log.with(20, "\u001b[31man Err\u001b[0mor in color")
    serveLog(() => new Response(`${sent.join("\r\n")}\r\n`))

    const result = await readLog({ find: "Error" })

    expect(result).toEqual({
      log: [...log.slice(0, 8), "--", ...log.slice(15, 33)].join("\n"),
    })
  })

  // Bug: two blocks that touch get a separator, as if lines were left out.
  test("joins two blocks with no line between them", async () => {
    const log = numbered.with(10, "match").with(21, "match")
    serveLog(() => new Response(log.join("\n")))

    const result = await readLog({ find: "match" })

    expect(result.log).toBe(log.slice(5, 27).join("\n"))
  })

  // Bug: a search misses the text where the reader splits a long line, or the
  // result shows one long line as several lines.
  test("finds a text across the split of a long line", async () => {
    const line = `${"x".repeat(1_999)}🚀${"y".repeat(1_995)}needle${"z".repeat(9)}`
    serveLog(() => new Response(`${line}\n`))

    const result = await readLog({ find: "needle" })

    expect(result).toEqual({ log: line })
  })

  // Bug: a long line near a match counts as several of the 5 lines around it, so
  // lines that say what failed are left out.
  test("counts a long line as one of the lines around a match", async () => {
    const log = numbered
      .with(2, "x".repeat(5_000))
      .with(6, "a needle")
      .with(8, "y".repeat(5_000))
    serveLog(() => new Response(`${log.join("\n")}\n`))

    const result = await readLog({ find: "needle" })

    expect(result).toEqual({ log: log.slice(1, 12).join("\n") })
  })

  // Bug: an empty answer gives no reason, so the model takes it for an empty
  // log.
  test("says that no line holds the text", async () => {
    serveLog(() => new Response("one\ntwo\n"))

    expect(await readLog({ find: "error" })).toEqual({
      note: 'No line of the log holds "error". The match is exact, also in upper and lower case.',
      log: "",
    })
  })

  // Bug: a search with many matches gives a result that the model cannot take,
  // or drops the last matches, which are near the failure.
  test("keeps the last matches when they do not fit", async () => {
    const log = Array.from({ length: 5_000 }, (_, at) => `error number ${at}`)
    serveLog(() => new Response(log.join("\n")))

    const result = await readLog({ find: "error" })

    expect(result.log).toBe(log.join("\n").slice(-20_000))
    expect(result.note).toContain("Cut:")
  })

  // Bug: GitHub removed the log, and the call reads as a failure of the tool,
  // so the model does not go on with the diff (criterion 64).
  test.each<[string, number, "api" | "download"]>([
    ["the API says that there is none", 404, "api"],
    ["the API says that it is gone", 410, "api"],
    ["the download is not there", 404, "download"],
    ["the download is gone", 410, "download"],
  ])("gives no log and the reason when %s", async (_, status, server) => {
    const gone = () => new Response("gone", { status })
    if (server === "api") github.route("actions/jobs/:id/logs", gone)
    else serveLog(gone)

    const result = await readLog()

    expect(result.log).toBeNull()
    expect(result.reason).toContain(`HTTP ${status}`)
  })

  // Bug: the signed URL of a log, which reads the log with no token, or the
  // token itself reaches the model through an error (criterion 63). A refusal
  // of the log storage can repeat the URL in its body.
  test.each<[string, string, () => void]>([
    [
      "a refused download",
      "HTTP 403",
      () =>
        serveLog(() => new Response("bad sig=fake-signature", { status: 403 })),
    ],
    [
      // The connection closes after the headers and part of the log. The
      // stream errors with no reason, so the fake server prints nothing.
      // A body that is not the gzip that its header names breaks the read
      // too, but then Bun's fetch prints "Decompression error: ZlibError".
      "a download that breaks",
      "The download that GitHub redirected to failed.",
      () => serveLog(() => new Response(cutBody())),
    ],
    [
      "a refusal of the API",
      "HTTP 403",
      () =>
        github.route("actions/jobs/:id/logs", () =>
          Response.json({ message: "sig=fake-signature" }, { status: 403 }),
        ),
    ],
  ])(
    "gives the model %s as an error with no URL and no token",
    async (_, expected, serve) => {
      serve()

      const result = await callAsModel(createJobLogTool(options), {
        repo,
        jobId: 7,
      })

      expect(result).toMatchObject({ isError: true, failure: null })
      expect(result.text).toContain(expected)
      for (const secret of ["sig=", "127.0.0.1", "fake-installation-token"]) {
        expect(result.text).not.toContain(secret)
      }
    },
  )
})

type DiffResult = {
  note?: string
  commits: { commit: string; message: string; author: string | null }[]
  files: {
    path: string
    status: string
    previousPath?: string
    patch?: string
  }[]
}

const readDiff = async (input: { head: string; base?: string }) =>
  (await resultOf(createDiffTool(options), {
    repo,
    ...input,
  })) as unknown as DiffResult

// A compare answer with these commits and files.
function serveCompare(
  commits: ReturnType<typeof fakeCommit>[],
  files: object[],
  total = commits.length,
) {
  github.route("compare/:range", () =>
    Response.json({ total_commits: total, commits, files }),
  )
}

const changed = (filename: string, patch?: string) => ({
  filename,
  status: "modified",
  patch,
})

describe("github.diff", () => {
  const first = "1".repeat(40)
  const second = "2".repeat(40)
  const third = "3".repeat(40)

  // Bug: with no base the model gets no change, or the result holds the mail
  // address of an author.
  test("gives one commit with its files", async () => {
    addContentRoutes(github)

    const result = await readDiff({ head: second })

    expect(result).toEqual({
      commits: [
        {
          commit: second,
          message: "Read the cart total in one place",
          author: "Example Author",
        },
      ],
      files: [
        {
          path: "src/cart.ts",
          status: "modified",
          patch: expect.stringContaining("-  if (!cart.items) return 0"),
        },
      ],
    })
    expect(github.requests.at(-1)!.path).toBe(
      `/repos/${repo}/commits/${second}`,
    )
  })

  // Bug: the diagnosis sees only the last commit, and misses the commit between
  // the green one and the failing one that broke the check.
  test("gives the commits and the files between two commits", async () => {
    addContentRoutes(github)

    const result = await readDiff({ base: first, head: third })

    expect(result.commits.map((commit) => commit.commit)).toEqual([
      second,
      third,
    ])
    expect(result.files.map((file) => file.path)).toEqual(["src/cart.ts"])
    expect(result.note).toBeUndefined()
    // No `per_page` and no `page`: only then is the last commit of a long range
    // the newest one.
    expect(github.requests.at(-1)!.path).toBe(
      `/repos/${repo}/compare/${first}...${third}`,
    )
  })

  // Bug: a renamed file looks like a new one, or a file with no patch makes the
  // answer unreadable.
  test("gives the old path of a renamed file, and a file with no patch", async () => {
    serveCompare(
      [fakeCommit(second, "Move the logo")],
      [
        {
          filename: "new.png",
          status: "renamed",
          previous_filename: "old.png",
        },
      ],
    )

    const result = await readDiff({ base: first, head: second })

    expect(result.files).toEqual([
      { path: "new.png", status: "renamed", previousPath: "old.png" },
    ])
  })

  // Bug: the patch of a lock file fills the result and hides the patch of the
  // file that broke the check.
  test("cuts a large patch and keeps the small ones whole", async () => {
    const lock = '+ "a-package": "1.0.0",\n'.repeat(5_000)
    const source = "@@ -1 +1 @@\n-return 0\n+return items.length"
    serveCompare(
      [fakeCommit(second, "Add a package")],
      [changed("bun.lock", lock), changed("src/cart.ts", source)],
    )

    const result = await readDiff({ base: first, head: second })

    const [large, small] = result.files
    expect(small!.patch).toBe(source)
    expect(large!.patch!.length).toBeGreaterThan(20_000)
    expect(large!.patch).toEndWith("\n[patch cut]")
    expect(lock).toStartWith(large!.patch!.replace("\n[patch cut]", ""))
    expect(result.note).toContain("patches cut: 1")
  })

  // Bug: a long range of commits and files gives a result above the limit, or
  // drops the commit that failed.
  test("keeps the newest commits and says what it left out", async () => {
    const commits = Array.from({ length: 250 }, (_, at) =>
      fakeCommit(
        String(at).padStart(40, "0"),
        `Change ${at} ${"x".repeat(2_000)}`,
      ),
    )
    const files = Array.from({ length: 300 }, (_, at) =>
      changed(`src/a/long/folder/name/file-${at}.ts`, "+x\n".repeat(200)),
    )
    serveCompare(commits, files, 400)

    const result = await readDiff({ base: first, head: second })

    expect(result.commits.at(-1)!.commit).toBe(commits.at(-1)!.sha)
    expect(result.commits.at(-1)!.message).toStartWith("Change 249 ")
    expect(result.files[0]!.path).toBe(files[0]!.filename)
    // Only the commits that GitHub gave can be left out here. The other note
    // counts the commits that GitHub did not give.
    expect(result.note).toContain(
      `older commits left out: ${250 - result.commits.length}`,
    )
    expect(result.note).toContain(
      `files left out: ${300 - result.files.length}`,
    )
    expect(result.note).toContain("GitHub gave 250 of the 400 commits")
    expect(result.note).toContain("300 files at most")
  })

  // Bug: text from a stranger leads the model to name a commit of a fork of
  // another owner, or two ranges in one value.
  test.each([
    ["a commit of another owner", "other-owner:main"],
    ["a range", "main...other"],
  ])("sends no request for %s", async (_, value) => {
    for (const input of [
      { repo, head: value },
      { repo, head: first, base: value },
    ]) {
      const result = await callAsModel(createDiffTool(options), input)
      expect(result.isError).toBe(true)
    }
    expect(github.requests).toEqual([])
  })

  // Bug: a branch name with a slash becomes two parts of the path.
  test("sends a branch name as one part of the path", async () => {
    await callAsModel(createDiffTool(options), { repo, head: "feature/cart" })

    expect(github.requests.at(-1)!.path).toBe(
      `/repos/${repo}/commits/feature%2Fcart`,
    )
  })

  // Bug: an unknown commit or an odd answer fails the run, or reads as no
  // sentence.
  test.each<[string, () => Response, string]>([
    [
      "an unknown commit",
      () => Response.json({ message: "Not Found" }, { status: 404 }),
      "HTTP 404",
    ],
    ["an answer of another shape", () => Response.json([]), "cannot read"],
  ])("gives the model %s as an error", async (_, answer, expected) => {
    github.route("commits/:ref", answer)

    const result = await callAsModel(createDiffTool(options), {
      repo,
      head: first,
    })

    expect(result).toMatchObject({ isError: true, failure: null })
    expect(result.text).toContain(expected)
  })
})

describe("the GitHub content tools", () => {
  // Bug: the owner cannot see which variable to set.
  test.each<[typeof createDiffTool | typeof createJobLogTool, object]>([
    [createJobLogTool, { repo, jobId: 7 }],
    [createDiffTool, { repo, head: "main" }],
  ])(
    "name the variables when the GitHub App is not set",
    async (create, input) => {
      const result = await callAsModel(
        create({ client: () => undefined }),
        input,
      )

      expect(result).toMatchObject({ isError: true, failure: null })
      expect(result.text).toContain("GITHUB_APP_ID")
      expect(result.text).toContain("GITHUB_APP_PRIVATE_KEY")
    },
  )
})
