import { describe, expect, test } from "bun:test"

import {
  KnownResult,
  ToolError,
  type GitHubRecord,
  type Received,
} from "../define"
import { memoryStore } from "./kv"
import { createPrOpenTool, findClosingKeyword, profileLines } from "./pr"

describe("the closing keyword check of pr.open", () => {
  // Bug: the model writes "fixes #12" for an unrelated issue, and the merge of
  // the pull request closes that issue (ticket loop spec 5.7).
  test("finds a keyword before an issue reference, and nothing else", () => {
    const found = [
      "Closes #12",
      "this fixes #3 for good",
      "Resolved: #7",
      "fix owner/repo#4",
      "CLOSED https://github.com/owner/repo/issues/9",
      "resolves https://github.com/owner/repo/pull/10",
      // Bug: "a pull request closes an issue that is not its own", through a
      // form that the check let pass. A test on GitHub (2026-12-04) showed
      // that each of these links the issue: GitHub reads the rendered text,
      // so a keyword before any link to an issue counts.
      "Fixes GH-12",
      "fixes gh-12",
      "Closes : #12",
      "Fixes\t#12",
      "Fixes [the bug](https://github.com/owner/repo/issues/9)",
      "Fixes [the bug][one]",
      "Fixes [two]",
      "Fixes <https://github.com/owner/repo/issues/9>",
      'Fixes <a href="https://github.com/owner/repo/issues/9">the bug</a>',
    ]
    const clean = [
      "for #12",
      "see #12",
      "hotfix #3",
      "fix the parser",
      "Close the file before the rename",
      "fixing #5",
    ]
    expect(found.map(findClosingKeyword)).toEqual([
      "Closes #12",
      "fixes #3",
      "Resolved: #7",
      "fix owner/repo#4",
      "CLOSED https://github.com/owner/repo/issues/9",
      "resolves https://github.com/owner/repo/pull/10",
      "Fixes GH-12",
      "fixes gh-12",
      "Closes : #12",
      "Fixes\t#12",
      "Fixes [",
      "Fixes [",
      "Fixes [",
      "Fixes <",
      "Fixes <",
    ])
    expect(clean.map(findClosingKeyword)).toEqual(clean.map(() => null))
  })
})

function fakeContext() {
  const base = "1".repeat(40)
  const work = (head: string): Received => ({
    base,
    head,
    baseTree: "3".repeat(40),
    headTree: `4${head.slice(1)}`,
    files: [
      {
        path: "approved.txt",
        status: "added",
        mode: "100644",
        blob: "5".repeat(40),
        added: 1,
        removed: 0,
      },
    ],
  })
  const state = {
    // The head of the workspace. The sandbox can commit again at any time.
    head: "2".repeat(40),
    imported: new Map<string, Received>(),
    received: 0,
    published: [] as Received[],
    // The GitHub record of the workspace row.
    record: {
      repository: "example/repo",
      branch: "agent/coder/1",
      pullRequest: null,
      branchHead: null,
      pushedCommit: null,
    } as GitHubRecord,
  }
  const context = {
    run: { id: "run" },
    agent: { id: "coder" },
    toolCall: { id: "original" },
    store: memoryStore(),
    sandbox: {
      commandSec: 60,
      exec: async () => {},
      kill: async () => {},
      status: async () => ({
        state: "ended" as const,
        timedOut: false,
        exitCode: 0,
        output: "",
        durationMs: 1,
      }),
      readFile: async () => new Uint8Array(),
      writeFile: async () => {},
      repository: {
        name: "example/repo",
        branch: "agent/coder/1",
        baseCommit: base,
        ticket: null,
        record: async () => ({ ...state.record }),
        receive: async () => {
          state.received += 1
          const received = work(state.head)
          state.imported.set(received.head, received)
          return received
        },
        imported: async (commit: string) => {
          const found = state.imported.get(commit)
          if (found === undefined) throw new ToolError("not imported")
          return found
        },
        openPullRequest: async (
          published: Received,
          _text: unknown,
          _call: unknown,
          signal?: AbortSignal,
        ) => {
          // The real one stops only before the branch is made.
          signal?.throwIfAborted()
          state.published.push(published)
          return { url: "https://github.com/example/repo/pull/1" }
        },
        changes: async () => [],
        fetchRef: () => Promise.reject(new Error("Not used.")),
        baseBranch: async () => "main",
        pullRequest: () => Promise.reject(new Error("Not used.")),
        renew: () => Promise.reject(new Error("Not used.")),
        branchHead: () => Promise.reject(new Error("Not used.")),
        updatePullRequest: async (published: Received) => {
          state.published.push(published)
          return { url: "https://github.com/example/repo/pull/1" }
        },
        reconcile: async () => null,
      },
    },
  }
  return { context, state }
}

describe("the approval check of the pr.open handler", () => {
  const text = { title: "Add a file", body: "Adds it." }

  // Bug (design B): the sandbox sends a call of pr.open with no hook before
  // it, and the handler opens a pull request that the owner never saw.
  test("refuses a call with no approved commit, and writes nothing", async () => {
    const { context, state } = fakeContext()
    const tool = createPrOpenTool()
    await expect(tool.handler(text, context)).rejects.toThrow(
      "has no approval of the owner",
    )
    await expect(
      tool.handler(text, {
        ...context,
        approvedCall: { toolUseId: "original", input: text, commit: null },
      }),
    ).rejects.toThrow("names no imported commit")
    expect(state.received).toBe(0)
    expect(state.published).toEqual([])
  })

  // Bug: the model gets approval for one title and body, then calls again
  // with another text and the same approved commit.
  test("refuses a title or a body that differs from the card", async () => {
    const { context, state } = fakeContext()
    const tool = createPrOpenTool()
    const card = await tool.approval!(text, context)
    for (const other of [
      { ...text, title: "Another title" },
      { ...text, body: "Another body." },
    ]) {
      await expect(
        tool.handler(other, {
          ...context,
          approvedCall: {
            toolUseId: "original",
            input: text,
            commit: card.commit!,
            target: card.target!,
          },
        }),
      ).rejects.toThrow("differs from the approved card")
    }
    expect(state.published).toEqual([])
  })

  // Bug: the sandbox commits again after the card, and the pull request
  // holds work that the owner never reviewed.
  test("publishes the commit on the card, not a later commit of the workspace", async () => {
    const { context, state } = fakeContext()
    const tool = createPrOpenTool()
    const card = await tool.approval!(text, context)
    const approved = state.head
    state.head = "6".repeat(40)
    await tool.handler(text, {
      ...context,
      toolCall: { id: "repeat" },
      approvedCall: {
        toolUseId: "original",
        input: text,
        commit: card.commit!,
        target: card.target!,
      },
    })
    expect(card.commit).toBe(approved)
    expect(state.received).toBe(1)
    expect(state.published.map(({ head }) => head)).toEqual([approved])
  })

  // Bug: a stop for a deploy before the branch threw a plain abort, so the
  // call was recorded as failed and the whole run failed.
  test("a stop before the branch is a refusal that wrote nothing", async () => {
    const { context, state } = fakeContext()
    const tool = createPrOpenTool()
    const card = await tool.approval!(text, context)
    const stop = new AbortController()
    stop.abort()
    const call = tool.handler(text, {
      ...context,
      signal: stop.signal,
      approvedCall: {
        toolUseId: "original",
        input: text,
        commit: card.commit!,
        target: card.target!,
      },
    })
    await expect(call).rejects.toBeInstanceOf(ToolError)
    await expect(call).rejects.toThrow("stopped before it wrote the branch")
    expect(state.published).toEqual([])
  })

  // Bug: a stop after the branch, then a failure of GitHub, told the model
  // that nothing was written, while a branch with no pull request was there.
  test("a failure after the branch keeps its own message under a stop", async () => {
    const { context } = fakeContext()
    const tool = createPrOpenTool()
    const card = await tool.approval!(text, context)
    const stop = new AbortController()
    context.sandbox.repository.openPullRequest = async () => {
      stop.abort()
      throw new Error("GitHub answered 502 to the pull request.")
    }
    const call = tool.handler(text, {
      ...context,
      signal: stop.signal,
      approvedCall: {
        toolUseId: "original",
        input: text,
        commit: card.commit!,
        target: card.target!,
      },
    })
    await expect(call).rejects.toThrow("GitHub answered 502")
  })

  // Bug: another call of the chat writes the branch after the card, and the
  // approved call moves the branch from a head that the owner never saw
  // (interactive session 5.8 step 3).
  test("refuses a call whose pull request changed after the approval, and writes nothing", async () => {
    const { context, state } = fakeContext()
    const tool = createPrOpenTool()
    const card = await tool.approval!(text, context)
    expect(card.target).toMatchObject({ mode: "create", branchHead: null })
    state.record = {
      ...state.record,
      pullRequest: 7,
      branchHead: "8".repeat(40),
      pushedCommit: "9".repeat(40),
    }
    await expect(
      tool.handler(text, {
        ...context,
        approvedCall: {
          toolUseId: "original",
          input: text,
          commit: card.commit!,
          target: card.target!,
        },
      }),
    ).rejects.toThrow(
      "The pull request of this chat changed after the approval. Call pr.open again.",
    )
    expect(state.published).toEqual([])
  })

  // Bug: the branch of the chat went back to an earlier commit, and a call
  // with no new work hears that the pull request holds its work.
  test("a call with no new work gets a card when the branch is not at the recorded head", async () => {
    const { context, state } = fakeContext()
    const repository = context.sandbox.repository as Record<string, unknown>
    const recorded = "8".repeat(40)
    let live = "7".repeat(40)
    state.record = {
      ...state.record,
      pullRequest: 7,
      branchHead: recorded,
      pushedCommit: "9".repeat(40),
    }
    repository.receive = async () => ({
      base: "9".repeat(40),
      head: "2".repeat(40),
      baseTree: "3".repeat(40),
      headTree: "3".repeat(40),
      files: [],
    })
    repository.pullRequest = async () => ({
      number: 7,
      url: "https://github.com/example/repo/pull/7",
      state: "open",
      head: "agent/coder/1",
      headCommit: recorded,
    })
    let tree = "4".repeat(40)
    repository.branchHead = async () => ({ commit: live, tree })
    const tool = createPrOpenTool()
    const card = await tool.approval!(text, context)
    expect(card.target).toMatchObject({ mode: "update", branchHead: recorded })
    expect(card.question).toBe("Check pull request #7?")

    // The branch is at the recorded head, but its tree is not the tree of
    // the work: the diff came from an older pushed commit.
    live = recorded
    expect((await tool.approval!(text, context)).question).toBe(
      "Update pull request #7?",
    )

    tree = "3".repeat(40)
    await expect(tool.approval!(text, context)).rejects.toBeInstanceOf(
      KnownResult,
    )
  })
})

describe("the check gate of pr.open", () => {
  const text = { title: "Add a file", body: "Adds it." }

  // A context whose run profile has the check steps a, b and c. Each step
  // ends as `ends` says, and `kills` is the step at which the memory record
  // counts one more kill.
  function checkedContext(
    ends: Record<string, number>,
    kills: string | null = null,
    changes = "",
  ) {
    const { context, state } = fakeContext()
    const blocks: unknown[] = []
    const scripts = new Map<string, string>()
    let oomKills = 0
    const sandbox = {
      ...context.sandbox,
      exec: async (id: string, script: string) => {
        scripts.set(id, script)
      },
      status: async (id: string) => {
        if (scripts.get(id)?.includes("git status --porcelain")) {
          return {
            state: "ended" as const,
            timedOut: false,
            exitCode: changes === "" ? 0 : 5,
            output: changes,
            durationMs: 10,
          }
        }
        const step = /exec 'run' '(\w)'/.exec(scripts.get(id) ?? "")?.[1] ?? ""
        if (step === kills) oomKills += 1
        return {
          state: "ended" as const,
          timedOut: false,
          exitCode: ends[step] ?? 0,
          output: `the output of ${step}`,
          durationMs: 2000,
        }
      },
      check: {
        steps: ["a", "b", "c"].map((name) => ({ name, run: ["run", name] })),
        files: [],
        memory: async () => ({ oomKills, peakBytes: 4096 * 1024 * 1024 }),
        record: async (block: unknown) => {
          blocks.push(block)
        },
        refusals: async () => 0,
      },
    }
    return { context: { ...context, sandbox }, state, blocks }
  }

  // Bug: pr.open opens a pull request when a step of the check fails.
  test("a failed step refuses the call before the import, and the steps after it do not run", async () => {
    const { context, state, blocks } = checkedContext({ b: 2 })
    const card = createPrOpenTool().approval!(text, context)
    await expect(card).rejects.toBeInstanceOf(KnownResult)
    await expect(card).rejects.toThrow('The step "b" failed with exit code 2.')
    await expect(card).rejects.toThrow("the output of b")
    expect(state.received).toBe(0)
    expect(blocks).toMatchObject([
      {
        source: "pr.open",
        passed: false,
        steps: [
          { name: "a", state: "pass" },
          { name: "b", state: "fail", exitCode: 2 },
          { name: "c", state: "not_run" },
        ],
      },
    ])
  })

  // Bug: a step that the kernel kills for memory shows as exit code 137, and
  // the model looks for a bug in the code.
  test("a memory kill shows as one, with its peak", async () => {
    const { context, state, blocks } = checkedContext({ a: 137 }, "a")
    const card = createPrOpenTool().approval!(text, context)
    await expect(card).rejects.toThrow(
      'killed a process of the step "a" for memory',
    )
    expect(state.received).toBe(0)
    expect(blocks).toMatchObject([
      {
        steps: [
          { name: "a", state: "memory_kill", peakBytes: 4096 * 1024 * 1024 },
          { name: "b", state: "not_run" },
          { name: "c", state: "not_run" },
        ],
      },
    ])
  })

  // Bug: the check ran on the files of the workspace, but the pull request
  // got only the commits, so a check that passed on a change that no commit
  // held opened a pull request that fails.
  test("changes that no commit holds refuse the call before the check", async () => {
    const { context, state, blocks } = checkedContext({}, null, " M src/a.ts")
    const card = createPrOpenTool().approval!(text, context)
    await expect(card).rejects.toBeInstanceOf(KnownResult)
    await expect(card).rejects.toThrow("Commit the changes")
    await expect(card).rejects.toThrow("src/a.ts")
    expect(blocks).toEqual([])
    expect(state.received).toBe(0)
  })

  test("a passed check lets the card through", async () => {
    const { context, state } = checkedContext({})
    const card = await createPrOpenTool().approval!(text, context)
    expect(card.commit).toBe(state.head)
    expect(state.received).toBe(1)
  })
})

// Bug: a run that weakens the check (a script that its steps call) or edits
// the run profile got a card that did not say so (run profile spec 3.3, 3.5).
test("the card names a change to the run profile and to a file of the check", () => {
  const file = (path: string) => ({
    path,
    status: "modified" as const,
    mode: "100644",
    blob: "5".repeat(40),
    added: 1,
    removed: 1,
  })
  const checkFiles = ["package.json", "scripts/"]
  expect(
    profileLines(
      [
        "src/a.ts",
        "scripts-old/x.ts",
        "scripts/lint.ts",
        ".agents/Containerfile",
      ].map(file),
      checkFiles,
    ),
  ).toEqual([
    "This pull request changes the run profile: `.agents/Containerfile`. It applies only after you merge it and approve it.",
    "This pull request changes a file of the check: `scripts/lint.ts`.",
  ])
  expect(profileLines([file("src/a.ts")], checkFiles)).toEqual([])
})
