// The check endpoints of the fake GitHub: check suites, check runs, workflow
// runs, jobs and the commits of a branch. The data is invented. It is one
// branch `main` of one repository, with the suites, runs and commits that the
// GitHub fixtures in tests/fixtures/github and the `ci-triage` recordings
// name. The recordings live with the agent, outside this repository.

import type { FakeGitHub } from "./fake-github"

export const checkRepo = "example-owner/widget-shop"
export const ciWorkflowId = 800000001
export const buildsCheckName = "Workers Builds: widget-shop"

/** The commit whose 40 characters are all `digit`. */
export const sha = (digit: number) => String(digit).repeat(40)

// The commits of `main`, oldest first, each with the end of its CI run. The
// suite of a commit that passed has an id too, but only some have a fixture.
const timeline = [
  { commit: 1, ci: "success", time: "2026-11-27T16:30:00Z" },
  { commit: 2, ci: "failure", time: "2026-11-28T08:57:10Z", suite: 900000001 },
  { commit: 3, ci: "failure", time: "2026-11-28T14:07:00Z", suite: 900000002 },
  { commit: 4, ci: "success", time: "2026-11-29T10:12:30Z", suite: 900000012 },
  { commit: 5, ci: "failure", time: "2026-11-29T18:41:00Z", suite: 900000003 },
]

type Entry = (typeof timeline)[number]

// The ids of the CI run of one commit. The three failed suites and their runs
// and jobs end in 1, 2 and 3, as in the recordings.
const ids: Record<number, { run: number; job: number }> = {
  1: { run: 810000010, job: 700000010 },
  2: { run: 810000001, job: 700000001 },
  3: { run: 810000002, job: 700000002 },
  4: { run: 810000012, job: 700000012 },
  5: { run: 810000003, job: 700000003 },
}

function idsOf(commit: number) {
  const found = ids[commit]
  if (found === undefined) throw new Error(`Commit ${commit} has no CI run.`)
  return found
}

// The suite of the other app. It checks commit 2, and its check passes on
// every other commit.
const buildsSuiteId = 900000011

const actions = { slug: "github-actions", name: "GitHub Actions" }
const builds = {
  slug: "cloudflare-workers-and-pages",
  name: "Cloudflare Workers and Pages",
}

const page = (path: string) => `https://example.com/${checkRepo}/${path}`

function ciCheckRun({ commit, ci, time }: Entry) {
  const { run, job } = idsOf(commit)
  return {
    id: job,
    name: "test",
    head_sha: sha(commit),
    status: "completed",
    conclusion: ci,
    completed_at: time,
    details_url: page(`actions/runs/${run}/job/${job}`),
    output: { title: null, summary: null, text: null },
    app: actions,
  }
}

function buildsCheckRun({ commit, time }: Entry) {
  const buildId = `00000000-0000-4000-8000-00000000000${commit}`
  const conclusion = commit === 2 ? "failure" : "success"
  return {
    id: 700000100 + commit,
    name: buildsCheckName,
    head_sha: sha(commit),
    status: "completed",
    conclusion,
    completed_at: time,
    details_url: `https://example.com/builds/${buildId}`,
    output: {
      title: conclusion === "success" ? "Build succeeded" : "Build failed",
      summary: `Build ID: ${buildId}\nhttps://example.com/builds/${buildId}`,
      text: "",
    },
    app: builds,
  }
}

const list = <T>(key: string, items: T[]) =>
  Response.json({ total_count: items.length, [key]: items })

const notFound = () => Response.json({ message: "Not Found" }, { status: 404 })

export type CheckRoutesOptions = {
  /**
   * The suite of the event of a test: the history ends at its commit, as it
   * did when that event arrived. Without it, the history holds every commit.
   */
  until?: 900000001 | 900000002 | 900000003
}

export function addCheckRoutes(
  github: FakeGitHub,
  options: CheckRoutesOptions = {},
) {
  const end = timeline.findIndex((entry) => entry.suite === options.until)
  /** Newest first, as GitHub lists them. */
  const history = timeline
    .slice(0, end === -1 ? timeline.length : end + 1)
    .toReversed()

  // The suite with this id, with its check runs.
  function suiteOf(id: string) {
    const other = Number(id) === buildsSuiteId
    const entry = timeline.find((one) =>
      other ? one.commit === 2 : one.suite === Number(id),
    )
    if (!entry) return null
    const checkRun = other ? buildsCheckRun(entry) : ciCheckRun(entry)
    return {
      entry,
      suite: {
        id: Number(id),
        head_branch: "main",
        head_sha: sha(entry.commit),
        status: "completed",
        conclusion: checkRun.conclusion,
        app: checkRun.app,
      },
      checkRuns: [checkRun],
    }
  }

  const workflowRun = ({ commit, ci, time }: Entry) => ({
    id: idsOf(commit).run,
    workflow_id: ciWorkflowId,
    name: "CI",
    head_branch: "main",
    head_sha: sha(commit),
    status: "completed",
    conclusion: ci,
    updated_at: time,
    head_repository: { full_name: checkRepo },
  })

  github.route("check-suites/:id", ({ params }) => {
    const found = params.id === undefined ? null : suiteOf(params.id)
    return found ? Response.json(found.suite) : notFound()
  })

  github.route("check-suites/:id/check-runs", ({ params }) => {
    const found = params.id === undefined ? null : suiteOf(params.id)
    return found ? list("check_runs", found.checkRuns) : notFound()
  })

  github.route("actions/runs", ({ query }) => {
    const id = Number(query.get("check_suite_id"))
    return list(
      "workflow_runs",
      timeline.filter((entry) => entry.suite === id).map(workflowRun),
    )
  })

  // Each CI run has a job that passed and the job of the check.
  github.route("actions/runs/:id/jobs", ({ params }) => {
    const entry = timeline.find(
      (one) => ids[one.commit]?.run === Number(params.id),
    )
    if (!entry) return notFound()
    const { job } = idsOf(entry.commit)
    const failed = entry.ci === "failure"
    return list("jobs", [
      {
        id: job + 500,
        name: "lint",
        conclusion: "success",
        steps: [{ name: "Run bun run lint", conclusion: "success" }],
      },
      {
        id: job,
        name: "test",
        conclusion: entry.ci,
        steps: [
          { name: "Set up job", conclusion: "success" },
          { name: "Run bun test", conclusion: entry.ci },
          { name: "Upload report", conclusion: failed ? "skipped" : "success" },
        ],
      },
    ])
  })

  github.route("actions/workflows/:id/runs", ({ params, query }) => {
    if (Number(params.id) !== ciWorkflowId) return notFound()
    const wanted = query.get("branch") ?? "main"
    return list(
      "workflow_runs",
      history.map(workflowRun).filter((run) => run.head_branch === wanted),
    )
  })

  // The commits of a branch, each with its parent. An unknown branch is not
  // found.
  github.route("commits", ({ query }) =>
    (query.get("sha") ?? "main") === "main"
      ? Response.json(
          history.map(({ commit }, at) => ({
            sha: sha(commit),
            parents: history
              .slice(at + 1, at + 2)
              .map((parent) => ({ sha: sha(parent.commit) })),
          })),
        )
      : notFound(),
  )

  github.route("commits/:ref/check-runs", ({ params, query }) => {
    const entry = timeline.find((one) => sha(one.commit) === params.ref)
    if (!entry) return notFound()
    const name = query.get("check_name")
    return list(
      "check_runs",
      [ciCheckRun(entry), buildsCheckRun(entry)].filter(
        (run) => name === null || run.name === name,
      ),
    )
  })
}
