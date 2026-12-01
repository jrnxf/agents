import { describe, expect, test } from "bun:test"

import { toolSandbox } from "../../tests/support/sandbox"
import { ToolError, type ToolContext } from "../define"
import { createFakeSandbox, type FakeScript } from "../sandbox/fake"
import { createFsTools, fsLimits } from "./fs"
import { memoryStore } from "./kv"
import { outputLimits } from "./output"

const runId = "run-1"
const callId = "toolu_1"

async function setup(options: { script?: FakeScript } = {}) {
  const fake = createFakeSandbox({ script: options.script })
  await fake.create(runId, {
    image: "agents-sandbox:1",
    limits: { memoryMb: 2048, cpus: 2, pids: 512, diskMb: 4096 },
  })
  const context: ToolContext = {
    run: { id: runId },
    agent: { id: "coder" },
    toolCall: { id: callId },
    store: memoryStore(),
    sandbox: toolSandbox(fake, runId, 600),
  }
  const put = (path: string, content: string | Uint8Array) =>
    fake.writeFile(
      runId,
      path,
      typeof content === "string" ? new TextEncoder().encode(content) : content
    )
  // The text of a file, with its byte order mark when it has one.
  const get = async (path: string) => {
    const bytes = await fake.readFile(runId, path)
    return bytes && new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
  }
  return { fake, context, put, get, fs: createFsTools({ pollMs: 1 }) }
}

// The message of the error that the tool gives to the model. A failure of any
// other kind fails the run, so the test fails on it.
async function refusal(call: unknown): Promise<string> {
  const error = await Promise.resolve(call).then(
    (result) => new Error(`The call did not fail: ${String(result)}`),
    (caught: unknown) => caught
  )
  if (!(error instanceof ToolError)) throw error
  return error.message
}

describe("fs.edit", () => {
  // Bug: an edit that changes nothing reads as done.
  test("fails and leaves the file as it was when the text is not in it", async () => {
    const { fs, context, put, get } = await setup()
    await put("repo/a.ts", "const a = 1\n")
    const edit = (path: string, oldString: string, newString: string) =>
      refusal(fs.edit.handler({ path, oldString, newString }, context))
    expect(await edit("a.ts", "const b", "const c")).toContain(
      "is not in /work/repo/a.ts"
    )
    expect(await edit("b.ts", "const a", "const c")).toContain("does not exist")
    expect(await edit("a.ts", "const a", "const a")).toContain("are the same")
    expect(await get("repo/a.ts")).toBe("const a = 1\n")
  })

  // Bug: the edit lands on another place than the one the model means.
  test("fails when the text is in the file more than once, also when the places overlap", async () => {
    const { fs, context, put, get } = await setup()
    for (const [content, oldString, count] of [
      ["x = 1\ny = 2\nx = 1\n", "x = 1", 2],
      ["aaa", "aa", 2],
      ["one\r\ntwo\none\ntwo\n", "one\ntwo", 2],
    ] as const) {
      await put("repo/a.txt", content)
      expect(
        await refusal(
          fs.edit.handler({ path: "a.txt", oldString, newString: "z" }, context)
        )
      ).toContain(`${count} times`)
      expect(await get("repo/a.txt")).toBe(content)
    }
  })

  // Bug: `$&` or `$1` in the new text changes what the file gets, or the
  // transcript shows no diff of the change.
  test("replaces the one place with the new text as it is, and gives the diff", async () => {
    const { fs, context, put, get } = await setup()
    await put("repo/src/a.ts", "const a = 1\nconst b = 2\n")
    const diff = await fs.edit.handler(
      {
        path: "src/a.ts",
        oldString: "b = 2",
        newString: "b = s.replace(/(x)/, '$& $1 $$')",
      },
      context
    )
    expect(await get("/work/repo/src/a.ts")).toBe(
      "const a = 1\nconst b = s.replace(/(x)/, '$& $1 $$')\n"
    )
    expect(diff).toBe(
      "--- /work/repo/src/a.ts\n+++ /work/repo/src/a.ts\n@@ -1,2 +1,2 @@\n const a = 1\n-const b = 2\n+const b = s.replace(/(x)/, '$& $1 $$')\n"
    )
  })

  // Bug: no edit of a file with Windows line ends ever matches, or an edit
  // mixes the two line ends or drops the byte order mark.
  test("matches the lines of a Windows file as the model reads them, and keeps its line ends", async () => {
    const { fs, context, put, get } = await setup()
    await put("repo/a.cs", "\ufeffone\r\ntwo\r\nthree\r\n")
    await fs.edit.handler(
      { path: "a.cs", oldString: "one\ntwo", newString: "one\n1.5\ntwo" },
      context
    )
    await fs.edit.handler(
      { path: "a.cs", oldString: "three", newString: "three\nfour" },
      context
    )
    expect(await get("repo/a.cs")).toBe(
      "\ufeffone\r\n1.5\r\ntwo\r\nthree\r\nfour\r\n"
    )
  })

  // Bug: an edit of a binary file writes it back with other bytes.
  test("refuses a file that is not UTF-8 text, and leaves its bytes", async () => {
    const { fs, context, put, fake } = await setup()
    for (const bytes of [
      new Uint8Array([0x61, 0xff, 0x62]),
      new Uint8Array([0x61, 0x00, 0x62]),
    ]) {
      await put("repo/a.bin", bytes)
      expect(
        await refusal(
          fs.edit.handler(
            { path: "a.bin", oldString: "a", newString: "c" },
            context
          )
        )
      ).toContain("not UTF-8 text")
      expect(await fake.readFile(runId, "repo/a.bin")).toEqual(bytes)
    }
  })

  // Bug: after a crash, the reconcile cannot see that the edit took effect,
  // and the model makes it a second time.
  test("refuses an edit whose result would look as if it did not take effect", async () => {
    const { fs, context, put, get } = await setup()
    await put("repo/a.txt", "aab\n")
    expect(
      await refusal(
        fs.edit.handler(
          { path: "a.txt", oldString: "ab", newString: "b" },
          context
        )
      )
    ).toContain("more of the text around it")
    expect(await get("repo/a.txt")).toBe("aab\n")
  })
})

describe("fs.write", () => {
  // Bug: the transcript shows no diff, or a write into a new folder fails.
  test("writes the whole file and gives its diff", async () => {
    const { fs, context, get } = await setup()
    const created = await fs.write.handler(
      { path: "new/deep/a.txt", content: "one\n" },
      context
    )
    expect(created).toBe(
      "--- /dev/null\n+++ /work/repo/new/deep/a.txt\n@@ -0,0 +1,1 @@\n+one\n"
    )
    const replaced = await fs.write.handler(
      { path: "/work/repo/new/deep/a.txt", content: "two\n" },
      context
    )
    expect(replaced).toContain("-one\n+two\n")
    expect(await get("repo/new/deep/a.txt")).toBe("two\n")
    // A diff with no change would read as a failed write.
    expect(
      await fs.write.handler(
        { path: "new/deep/a.txt", content: "two\n" },
        context
      )
    ).toContain("nothing changed")
  })

  // Bug: a write over a binary file fails, or shows a diff of broken text.
  test("replaces a file that is not text, and says why there is no diff", async () => {
    const { fs, context, put, get } = await setup()
    await put("repo/a.bin", new Uint8Array([0, 255]))
    expect(
      await fs.write.handler({ path: "a.bin", content: "text\n" }, context)
    ).toContain("not UTF-8 text")
    expect(await get("repo/a.bin")).toBe("text\n")
  })

  // Bug: a wrong path of the model stops the run.
  test("gives a path that cannot hold the file to the model", async () => {
    const { fs, context, put } = await setup()
    await put("repo/dir/a.txt", "a")
    for (const [path, part] of [
      ["dir", "folder"],
      ["dir/a.txt/b", "folder"],
      ["/etc/hosts", "outside /work"],
      ["../../a.txt", "outside /work"],
    ] as const) {
      expect(
        await refusal(fs.write.handler({ path, content: "x" }, context))
      ).toContain(part)
    }
  })

  // Bug: a large diff reaches the model as nothing (C6).
  test("cuts a long diff and keeps the full diff in a log", async () => {
    const { fs, context, get } = await setup()
    const content = "line\n".repeat(10_000)
    const diff = await fs.write.handler({ path: "big.txt", content }, context)
    expect(diff.length).toBeLessThan(outputLimits.maxChars + 200)
    expect(diff).toContain(`/work/logs/${callId}/diff`)
    expect((await get(`logs/${callId}/diff`))?.split("\n+line")).toHaveLength(
      10_001
    )
  })
})

describe("fs.read", () => {
  // Bug: the model cannot name a line, or cannot read one part of a file.
  test("numbers the lines of a file or of a range of it", async () => {
    const { fs, context, put } = await setup()
    await put("repo/src/a.ts", "one\r\ntwo\nthree\nfour\n")
    expect(await fs.read.handler({ path: "src/a.ts" }, context)).toBe(
      "1\tone\n2\ttwo\n3\tthree\n4\tfour"
    )
    expect(
      await fs.read.handler(
        { path: "/work/repo/src/a.ts", offset: 2, limit: 2 },
        context
      )
    ).toBe("2\ttwo\n3\tthree\n[Lines 2 to 3 of 4.]")
    // The log of a command is outside the clone.
    await put("logs/toolu_0/output", "done")
    expect(
      await fs.read.handler({ path: "/work/logs/toolu_0/output" }, context)
    ).toBe("1\tdone")
  })

  // Bug: a wrong path or line of the model stops the run.
  test("answers an empty file, and gives the model what it cannot read", async () => {
    const { fs, context, put } = await setup()
    await put("repo/empty", "")
    await put("repo/two", "a\nb\n")
    await put("repo/a.png", new Uint8Array([0x89, 0x50, 0x00]))
    expect(await fs.read.handler({ path: "empty" }, context)).toBe(
      "/work/repo/empty is empty."
    )
    for (const [input, part] of [
      [{ path: "none" }, "does not exist"],
      [{ path: "two", offset: 3 }, "has 2 lines"],
      [{ path: "a.png" }, "not UTF-8 text"],
      [{ path: "/etc/passwd" }, "outside /work"],
    ] as const) {
      expect(await refusal(fs.read.handler(input, context))).toContain(part)
    }
  })

  // Bug: a long file reaches the model as nothing (C6), or control codes
  // reach the store.
  test("removes control codes and cuts a long file", async () => {
    const { fs, context, put } = await setup()
    await put("repo/log", `\x1b[32mok\x1b[0m\x07\n${"x\n".repeat(20_000)}`)
    const text = await fs.read.handler({ path: "log" }, context)
    expect(text.startsWith("1\tok\n2\tx\n")).toBe(true)
    expect(text.endsWith("\n20001\tx")).toBe(true)
    expect(text.length).toBeLessThan(outputLimits.maxChars + 200)
    expect(text).toContain("/work/repo/log")
  })
})

describe("fs.search", () => {
  const input = { pattern: "TODO" }

  // Bug: no match looks like a broken search and stops the run.
  test("gives the matches, or says that there are none", async () => {
    let exitCode = 0
    const { fs, context } = await setup({
      script: () =>
        exitCode === 0
          ? { exitCode, output: "a.ts:3:\x1b[31mTODO\x1b[0m\n" }
          : { exitCode },
    })
    expect(await fs.search.handler(input, context)).toBe("a.ts:3:TODO\n")
    exitCode = 1
    expect(await fs.search.handler(input, context)).toBe("No match.")
  })

  // Bug: a bad pattern of the model stops the run, or a search that did not
  // finish reads as a full answer.
  test("gives a search that failed or did not finish to the model", async () => {
    let timedOut = false
    const { fs, context } = await setup({
      script: () =>
        timedOut
          ? { exitCode: 137, timedOut, output: "a.ts:1:TODO\n" }
          : { exitCode: 2, output: "rg: regex parse error:\n    (\n" },
    })
    expect(await refusal(fs.search.handler(input, context))).toContain(
      "regex parse error:\n    ("
    )
    timedOut = true
    const message = await refusal(fs.search.handler(input, context))
    expect(message).toContain("time limit")
    expect(message).toContain("a.ts:1:TODO")
  })

  // Bug: a long search result reaches the model as nothing (C6).
  test("cuts a long result and names the log file with all of it", async () => {
    const { fs, context } = await setup({
      script: () => ({ exitCode: 0, output: "a.ts:1:TODO\n".repeat(5000) }),
    })
    const text = await fs.search.handler(input, context)
    expect(text.length).toBeLessThan(outputLimits.maxChars + 200)
    expect(text).toContain(`/work/logs/${callId}/output`)
  })

  // Bug: a read that runs again after a crash starts a second search while
  // the first still writes the same log.
  test("follows a search that still runs from before a crash", async () => {
    let started = 0
    const { fake, fs, context } = await setup({
      script: () => {
        started += 1
        return { state: "running" }
      },
    })
    const sandbox = context.sandbox!
    await sandbox.exec(callId, "rg TODO", { timeoutSeconds: 60 })
    const looked = Promise.withResolvers<void>()
    const result = fs.search.handler(input, {
      ...context,
      sandbox: {
        ...sandbox,
        status: async (id) => {
          const status = await sandbox.status(id)
          looked.resolve()
          return status
        },
      },
    })
    // The tool has read the command as running before it ends.
    await looked.promise
    fake.finish(runId, callId, 0, "a.ts:1:TODO\n")
    expect(await result).toBe("a.ts:1:TODO\n")
    expect(started).toBe(1)
  })

  // Bug: a dead sandbox looks to the model like a file or a text that is not
  // there.
  test("every file tool fails the call when the sandbox fails", async () => {
    const lost = await setup({ script: () => ({ state: "lost" }) })
    const search = lost.fs.search.handler(input, lost.context)
    await expect(search).rejects.toThrow("stopped")
    await expect(search).rejects.not.toBeInstanceOf(ToolError)

    const { fake, fs, context } = await setup()
    await fake.stop(runId)
    for (const call of [
      () => fs.read.handler({ path: "a" }, context),
      () => fs.search.handler(input, context),
      () => fs.write.handler({ path: "a", content: "" }, context),
      () =>
        fs.edit.handler({ path: "a", oldString: "a", newString: "" }, context),
    ]) {
      await expect(Promise.resolve(call())).rejects.toMatchObject({
        code: "stopped",
      })
    }
  })
})

// Bug: a file tool reads a file of any size into the memory of the service,
// such as the log of a command that flooded its output.
describe("a file over the size limit", () => {
  const huge = new Uint8Array(fsLimits.maxFileBytes + 1).fill(0x61)

  test("is not read or edited, and the model learns another way", async () => {
    const { fs, context, put, fake } = await setup()
    await put("repo/huge", huge)
    for (const call of [
      () => fs.read.handler({ path: "huge", limit: 1 }, context),
      () =>
        fs.edit.handler(
          { path: "huge", oldString: "a", newString: "b" },
          context
        ),
    ]) {
      expect(await refusal(call())).toContain("shell.run")
    }
    expect((await fake.readFile(runId, "repo/huge"))?.length).toBe(huge.length)
  })

  test("can be replaced, with no diff", async () => {
    const { fs, context, put, get } = await setup()
    await put("repo/huge", huge)
    const input = { path: "huge", content: "small\n" }
    expect(await fs.write.reconcile!({ ...context, input })).toBeNull()
    expect(await fs.write.handler(input, context)).toContain("too large")
    expect(await get("repo/huge")).toBe("small\n")
  })

  test("an edit that made a file pass the limit is still seen as done", async () => {
    const { fs, context, put } = await setup()
    await put("repo/a.txt", `x${"a".repeat(fsLimits.maxFileBytes - 1)}`)
    const input = { path: "a.txt", oldString: "x", newString: "yy" }
    await fs.edit.handler(input, context)
    expect(await fs.edit.reconcile!({ ...context, input })).toContain(
      "took effect"
    )
  })
})

// M4 6.5: after a crash, the ledger has a start record and no result, and the
// reconcile reads the file. Null says that the call did not take effect.
describe("fs.write reconcile", () => {
  const input = { path: "a.txt", content: "new\n" }

  test("done when the file holds the content of the call, else not applied", async () => {
    const { fs, context, put } = await setup()
    const reconcile = () => fs.write.reconcile!({ ...context, input })
    expect(await reconcile()).toBeNull()
    await put("repo/a.txt", "old\n")
    expect(await reconcile()).toBeNull()
    await put("repo/a.txt", "new\n")
    expect(await reconcile()).toContain("/work/repo/a.txt")
  })
})

describe("fs.edit reconcile", () => {
  // Bug: after a crash, the model makes an edit a second time, or believes in
  // an edit that is not in the file.
  test.each([
    ["a change", "x = 1\n", "x = 1", "x = 2"],
    ["an added line", "one\n", "one", "one\ntwo"],
    ["a line added before", "two\n", "two", "one\ntwo"],
    ["a removed part", "one two\n", " two", ""],
    ["a shorter text", "one two\n", "one two", "one"],
    ["a Windows file", "a\r\nb\r\n", "a\nb", "a\nb\nc"],
  ])(
    "%s: not applied before the edit, done after it",
    async (_, before, oldString, newString) => {
      const { fs, context, put } = await setup()
      const input = { path: "a.txt", oldString, newString }
      await put("repo/a.txt", before)
      expect(await fs.edit.reconcile!({ ...context, input })).toBeNull()
      await fs.edit.handler(input, context)
      expect(await fs.edit.reconcile!({ ...context, input })).toContain(
        "/work/repo/a.txt"
      )
    }
  )

  // Bug: a crash right after the tool refused a call leaves the run to wait
  // for the owner, or tells the model that the refused edit took effect.
  test("a call that the tool refuses is not applied", async () => {
    const { fs, context, put } = await setup()
    await put("repo/a.txt", "one\n")
    for (const input of [
      { path: "/etc/hosts", oldString: "one", newString: "two" },
      { path: "a.txt", oldString: "one", newString: "one" },
    ]) {
      expect(await fs.edit.reconcile!({ ...context, input })).toBeNull()
    }
    const input = { path: "/etc/hosts", content: "x" }
    expect(await fs.write.reconcile!({ ...context, input })).toBeNull()
  })

  // The owner decides then, as for a write with no reconcile.
  test("a file that holds neither text, or no file: the result is not known", async () => {
    const { fs, context, put } = await setup()
    const input = { path: "a.txt", oldString: "one", newString: "two" }
    const reconcile = async () => fs.edit.reconcile!({ ...context, input })
    await expect(reconcile()).rejects.toThrow("not known")
    await put("repo/a.txt", "three\n")
    await expect(reconcile()).rejects.toThrow("not known")
  })
})
