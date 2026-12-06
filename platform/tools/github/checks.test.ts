import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { generateKeyPairSync } from "node:crypto"

import { createGitHubClient } from "../../github/app"
import {
  createToolCaller,
  memoryLedger,
  prepareCall,
} from "../../runtime/ledger"
import { createCheckTools, type CheckTools } from "./checks"
import { startFakeGitHub, type FakeGitHub } from "@/tests/support/fake-github"
import {
  addCheckRoutes,
  buildsCheckName,
  checkRepo,
  sha,
} from "@/tests/support/fake-github-checks"

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 })
const app = { appId: 123456, privateKey: keys.privateKey }

let github: FakeGitHub

beforeEach(() => {
  github = startFakeGitHub({ installed: [checkRepo] })
})

afterEach(() => github.stop())

// The two tools with a client that reads the fake GitHub.
function tools(): CheckTools {
  const client = createGitHubClient(app, { apiUrl: github.url })
  return createCheckTools({ client: () => client })
}

// One call as the runners make it: the text that the model gets, and the
// failure of the run when the call fails it.
async function callAsModel(
  name: keyof CheckTools,
  input: unknown,
  set: CheckTools = tools(),
) {
  const prepared = prepareCall({ policy: {} }, set[name], "call-1", input)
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

// The result of a call that must work.
async function resultOf(name: keyof CheckTools, input: unknown) {
  const { text, isError } = await callAsModel(name, input)
  if (isError) throw new Error(`The call failed: ${text}`)
  return JSON.parse(text) as unknown
}

describe("github.suite", () => {
  // Bug: the diagnosis does not know which job and step failed, so the model
  // reads the log of a job that passed.
  test("gives a suite of GitHub Actions with its failed jobs and steps", async () => {
    addCheckRoutes(github)

    expect(
      await resultOf("suite", { repo: checkRepo, suiteId: 900000001 }),
    ).toEqual({
      app: "github-actions",
      branch: "main",
      headSha: sha(2),
      status: "completed",
      conclusion: "failure",
      workflowRun: {
        id: 810000001,
        workflowId: 800000001,
        name: "CI",
        failedJobs: [
          { id: 700000001, name: "test", failedSteps: ["Run bun test"] },
        ],
      },
      checkRuns: [
        {
          id: 700000001,
          name: "test",
          conclusion: "failure",
          title: null,
          summary: null,
          detailsUrl: `https://example.com/${checkRepo}/actions/runs/810000001/job/700000001`,
        },
      ],
    })
  })

  // Bug: a failed check of another app loses the build id in its summary, or
  // the call fails because Actions has no run for the suite.
  test("gives the title and summary of a check of another app, with no Actions call", async () => {
    addCheckRoutes(github)

    const result = await resultOf("suite", {
      repo: checkRepo,
      suiteId: 900000011,
    })

    expect(result).toMatchObject({
      app: "cloudflare-workers-and-pages",
      checkRuns: [
        {
          name: buildsCheckName,
          title: "Build failed",
          summary: expect.stringContaining(
            "00000000-0000-4000-8000-000000000002",
          ),
        },
      ],
    })
    expect(result).not.toHaveProperty("workflowRun")
    expect(github.requests.map((one) => one.path).join(" ")).not.toContain(
      "/actions/",
    )
  })

  // Bug: long check texts make a result so large that the model gets nothing,
  // or the cut drops the failed check and keeps checks that passed.
  test("cuts long texts and a long result, and keeps the failed check", async () => {
    addCheckRoutes(github)
    const long = {
      title: `${"t".repeat(1_998)}🚀 end of the title`,
      summary: "s".repeat(50_000),
    }
    const run = (id: number, conclusion: string) => ({
      id,
      name: `check ${id}`,
      conclusion,
      details_url: null,
      output: long,
    })
    // GitHub lists the failed check last, and holds more than one page.
    github.route("check-suites/:id/check-runs", () =>
      Response.json({
        total_count: 130,
        check_runs: [
          ...Array.from({ length: 99 }, (_, at) => run(at + 1, "success")),
          run(100, "timed_out"),
        ],
      }),
    )

    const { text } = await callAsModel("suite", {
      repo: checkRepo,
      suiteId: 900000001,
    })

    expect(text.length).toBeLessThanOrEqual(30_000)
    expect(text.split("\n").at(-1)).toBe(
      "Cut: the result is longer than 30000 characters. Its end is not here.",
    )
    expect(text).toContain("100 of 130 check runs")
    expect(text).toContain('"failedSteps":["Run bun test"]')
    // The first check run is the failed one, with 2 000 characters at most in
    // each text and no half of a character.
    const first = JSON.parse(/"checkRuns":\[(\{.*?\})/.exec(text)![1]!) as {
      id: number
      title: string
      summary: string
    }
    expect(first.id).toBe(100)
    expect(first.title).toBe(`${"t".repeat(1_998)}…`)
    expect(first.summary).toBe(`${"s".repeat(1_999)}…`)
  })

  // Bug: a job that was cancelled, that did not start or that waits for a
  // person reads as one that passed, so a failed suite names no failed job. Or
  // the jobs that a failure cancelled come first and push it out of a cut.
  test("puts the jobs that did not pass first, the cancelled ones after the failed ones", async () => {
    addCheckRoutes(github)
    // One job, with one step, for each conclusion.
    const jobs = [
      "success",
      "cancelled",
      "startup_failure",
      "action_required",
      "failure",
    ].map((conclusion, at) => ({
      id: at + 1,
      name: conclusion,
      conclusion,
      steps: [{ name: `step of ${conclusion}`, conclusion }],
    }))
    github.route("check-suites/:id/check-runs", () =>
      Response.json({ total_count: jobs.length, check_runs: jobs }),
    )
    github.route("actions/runs/:id/jobs", () =>
      Response.json({ total_count: jobs.length, jobs }),
    )

    const result = (await resultOf("suite", {
      repo: checkRepo,
      suiteId: 900000001,
    })) as {
      checkRuns: { name: string }[]
      workflowRun: { failedJobs: { name: string; failedSteps: string[] }[] }
    }

    const order = ["startup_failure", "action_required", "failure", "cancelled"]
    expect(result.checkRuns.map((run) => run.name)).toEqual([
      ...order,
      "success",
    ])
    expect(result.workflowRun.failedJobs).toMatchObject(
      order.map((name) => ({ name, failedSteps: [`step of ${name}`] })),
    )
  })
})

// A workflow run of the branch, as GitHub lists it.
function listedRun(at: number, conclusion: string, from = checkRepo) {
  return {
    head_sha: `commit-${at}`,
    conclusion,
    updated_at: `2026-11-${String(28 - at).padStart(2, "0")}T12:00:00Z`,
    head_repository: { full_name: from },
  }
}

describe("github.history of a workflow", () => {
  // Bug: the diagnosis compares with the wrong commit, because the tool does
  // not name the newest green run before the failure.
  test("gives the results newest first and names the last green commit", async () => {
    addCheckRoutes(github, { until: 900000002 })

    expect(
      await resultOf("history", {
        repo: checkRepo,
        branch: "main",
        workflowId: 800000001,
      }),
    ).toEqual({
      results: [
        {
          commit: sha(3),
          conclusion: "failure",
          time: "2026-11-28T14:07:00Z",
        },
        {
          commit: sha(2),
          conclusion: "failure",
          time: "2026-11-28T08:57:10Z",
        },
        {
          commit: sha(1),
          conclusion: "success",
          time: "2026-11-27T16:30:00Z",
        },
      ],
      lastGreen: sha(1),
    })
  })

  // Bug: a green run of a fork, from a branch with the same name, is named as
  // the last green commit. Or a green run that is older than the 10 results
  // is, and a failure that came back reads as new or as a repeat in error.
  test("keeps 10 results of this repository and says that none is green", async () => {
    github.route("actions/workflows/:id/runs", () =>
      Response.json({
        workflow_runs: [
          listedRun(0, "success", "someone-else/widget-shop"),
          { ...listedRun(0, "success"), head_repository: null },
          // GitHub does not care about the case of a name.
          listedRun(1, "failure", "Example-Owner/Widget-Shop"),
          ...Array.from({ length: 9 }, (_, at) => listedRun(at + 2, "failure")),
          listedRun(11, "success"),
        ],
      }),
    )

    const result = (await resultOf("history", {
      repo: checkRepo,
      branch: "main",
      workflowId: 800000001,
    })) as { results: { commit: string }[] }

    expect(result.results.map((one) => one.commit)).toEqual(
      Array.from({ length: 10 }, (_, at) => `commit-${at + 1}`),
    )
    expect(result).toMatchObject({
      lastGreen: null,
      note: "None of these 10 results is green.",
    })
  })

  // Bug: a branch name with `&` or `#` reads the history of another branch, or
  // adds a parameter to the call.
  test("sends a branch name as one value", async () => {
    addCheckRoutes(github)
    const branch = "fix/a&per_page=1#b"

    await resultOf("history", {
      repo: checkRepo,
      branch,
      workflowId: 800000001,
    })

    const call = new URL(github.requests.at(-1)!.path, github.url)
    expect(call.searchParams.getAll("branch")).toEqual([branch])
    expect(call.searchParams.getAll("per_page")).toEqual(["100"])
    // A run that has not ended has no result.
    expect(call.searchParams.get("status")).toBe("completed")
  })
})

describe("github.history of a check of another app", () => {
  // Bug: a failed Cloudflare check has no workflow id, so the model gets no
  // last green commit for it.
  test("reads the check on the commits of the branch", async () => {
    addCheckRoutes(github, { until: 900000002 })

    expect(
      await resultOf("history", {
        repo: checkRepo,
        branch: "main",
        app: "cloudflare-workers-and-pages",
        checkName: buildsCheckName,
      }),
    ).toEqual({
      results: [
        {
          commit: sha(3),
          conclusion: "success",
          time: "2026-11-28T14:07:00Z",
        },
        {
          commit: sha(2),
          conclusion: "failure",
          time: "2026-11-28T08:57:10Z",
        },
        {
          commit: sha(1),
          conclusion: "success",
          time: "2026-11-27T16:30:00Z",
        },
      ],
      lastGreen: sha(3),
    })
  })

  type Check = { app: string; conclusion: string | null }

  // The commits that a branch reaches, newest first, as GitHub lists them. Each
  // has the ids of its parents, the first parent first.
  function serveCommits(commits: [id: string, ...parents: string[]][]) {
    github.route("commits", ({ query }) => {
      const from = commits.findIndex(([id]) => id === query.get("sha"))
      return Response.json(
        commits
          .slice(Math.max(0, from))
          // GitHub gives one page.
          .slice(0, Number(query.get("per_page")))
          .map(([id, ...parents]) => ({
            sha: id,
            parents: parents.map((parent) => ({ sha: parent })),
          })),
      )
    })
  }

  function serveChecks(checksOf: (commit: string) => Check[]) {
    github.route("commits/:ref/check-runs", ({ params }) => {
      const checks = checksOf(params.ref!)
      return Response.json({
        total_count: checks.length,
        check_runs: checks.map(({ app: slug, conclusion }) => ({
          status: conclusion === null ? "in_progress" : "completed",
          conclusion,
          completed_at: conclusion === null ? null : "2026-11-28T12:00:00Z",
          app: { slug },
        })),
      })
    })
  }

  // A branch of `count` commits in one line, newest first, where `checksOf`
  // gives the check runs of the commit at a place in that list.
  function branchOf(count: number, checksOf: (at: number) => Check[]) {
    serveCommits(
      Array.from({ length: count }, (_, at) =>
        at + 1 < count
          ? [`commit-${at}`, `commit-${at + 1}`]
          : [`commit-${at}`],
      ),
    )
    serveChecks((commit) => checksOf(Number(commit.replace("commit-", ""))))
  }

  const input = {
    repo: checkRepo,
    branch: "main",
    app: "example-ci",
    checkName: "build & test #1",
  }

  // Bug: the history takes the result of another app with the same check name,
  // counts a check that still runs, or ends at 10 commits and misses the green
  // commit behind commits that the check skipped.
  test("collects 10 ended results of the one app over more than 10 commits", async () => {
    // The check runs on every second commit.
    branchOf(40, (at) => [
      { app: "other-ci", conclusion: "success" },
      ...(at % 2 === 0
        ? [
            {
              app: "example-ci",
              conclusion: at === 0 ? null : at === 18 ? "success" : "failure",
            },
          ]
        : []),
    ])

    const result = (await resultOf("history", input)) as {
      results: { commit: string }[]
    }

    expect(result.results.map((one) => one.commit)).toEqual(
      Array.from({ length: 10 }, (_, at) => `commit-${(at + 1) * 2}`),
    )
    expect(result).toMatchObject({ lastGreen: "commit-18" })
    // It stops at the 10th result, and sends the check name as one value.
    const calls = github.requests.filter((one) =>
      one.path.includes("/check-runs"),
    )
    expect(calls).toHaveLength(21)
    expect(
      new URL(calls[0]!.path, github.url).searchParams.get("check_name"),
    ).toBe(input.checkName)
  })

  // Bug: a check that ran a long time ago makes one call read every commit of
  // the branch, or an empty history reads as a check that is green.
  test("stops after 30 commits and says what it did not find", async () => {
    branchOf(80, () => [])

    expect(await resultOf("history", input)).toEqual({
      results: [],
      lastGreen: null,
      note: "None of these 0 results is green. The tool looked at the last 30 commits of the branch.",
    })
    expect(
      github.requests.filter((one) => one.path.includes("/check-runs")),
    ).toHaveLength(30)
  })

  // The conclusion of the check on each commit that has one.
  function checked(conclusions: Record<string, string>) {
    serveChecks((commit) => {
      const conclusion = conclusions[commit]
      return conclusion ? [{ app: "example-ci", conclusion }] : []
    })
  }

  // Bug: a commit of a feature branch that a merge brought in, with a green
  // preview check, is named as the last green commit of the branch, which
  // never built it.
  test("follows only the first parent of a merge", async () => {
    serveCommits([
      ["merge", "main-2", "feature-2"],
      ["feature-2", "feature-1"],
      ["feature-1", "main-1"],
      ["main-2", "main-1"],
      ["main-1"],
    ])
    checked({
      merge: "failure",
      "feature-2": "success",
      "feature-1": "success",
      "main-2": "failure",
      "main-1": "success",
    })

    expect(await resultOf("history", input)).toMatchObject({
      results: [
        { commit: "merge" },
        { commit: "main-2" },
        { commit: "main-1" },
      ],
      lastGreen: "main-1",
    })
  })

  // Bug: a merge of a long branch fills the page with its commits, so the
  // history ends at the merge and finds no green commit.
  test("goes on past a merge of more commits than one page holds", async () => {
    serveCommits([
      ["merge", "main-1", "feature-0"],
      ...Array.from({ length: 120 }, (_, at): [string, string] => [
        `feature-${at}`,
        at + 1 < 120 ? `feature-${at + 1}` : "main-1",
      ]),
      ["main-1"],
    ])
    checked({ merge: "failure", "main-1": "success" })

    expect(await resultOf("history", input)).toMatchObject({
      results: [{ commit: "merge" }, { commit: "main-1" }],
      lastGreen: "main-1",
    })
  })

  // Bug: a call that names no workflow and no whole check reads something else,
  // or fails with a text that does not say what to give.
  test.each([{}, { app: "example-ci" }, { checkName: "build" }])(
    "asks for a workflow or a check when it gets %o",
    async (which) => {
      const { text, isError, failure } = await callAsModel("history", {
        repo: checkRepo,
        branch: "main",
        ...which,
      })

      expect({ isError, failure }).toEqual({ isError: true, failure: null })
      expect(text).toBe("Give workflowId, or app with checkName.")
      expect(github.requests).toEqual([])
    },
  )
})

describe("the check tools after a refusal", () => {
  const suiteCall = { repo: checkRepo, suiteId: 900000001 }

  // Bug: a read that fails ends the run, or gives the model a text such as `[`
  // that does not say what it could not read.
  test.each<[string, () => void, unknown, string]>([
    [
      "a repository where the App is not installed",
      () => {},
      { ...suiteCall, repo: "example-owner/other-shop" },
      "The GitHub App has no installation on example-owner/other-shop.",
    ],
    [
      "a suite that GitHub does not have",
      () => addCheckRoutes(github),
      { ...suiteCall, suiteId: 5 },
      `GitHub found nothing at check-suites/5 of ${checkRepo} (HTTP 404).`,
    ],
    [
      "a read that GitHub refuses",
      () =>
        github.route("check-suites/:id", () =>
          Response.json({ message: "no" }, { status: 403 }),
        ),
      suiteCall,
      `GitHub refused to read check-suites/900000001 of ${checkRepo} (HTTP 403). The App lacks a permission, or a rate limit is reached.`,
    ],
    [
      "an answer of another shape",
      () =>
        github.route("check-suites/:id", () => new Response("<html></html>")),
      suiteCall,
      `GitHub gave an answer that the tool cannot read: check-suites/900000001 of ${checkRepo}.`,
    ],
  ])("tells the model about %s", async (_, arrange, input, message) => {
    arrange()

    expect(await callAsModel("suite", input)).toEqual({
      text: message,
      isError: true,
      failure: null,
    })
  })

  // Bug: a host with no App gives an error that does not name what to set.
  test.each<[keyof CheckTools, unknown]>([
    ["suite", suiteCall],
    ["history", { repo: checkRepo, branch: "main", workflowId: 800000001 }],
  ])("names the variables when %s has no App", async (name, input) => {
    const set = createCheckTools({ client: () => undefined })

    expect(await callAsModel(name, input, set)).toEqual({
      text: "The GitHub tools are not set up. Set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY.",
      isError: true,
      failure: null,
    })
  })
})
