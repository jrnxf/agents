// The job logs, commits and compares of the fake GitHub. They are the ones that
// the `ci-triage` recordings name, so a replay of a recording gets an answer
// to each call. The recordings live with the agent, outside this repository.
// Every value is invented.

import type { FakeGitHub } from "./fake-github"

/** The repository of the recordings. The App must be installed on it. */
export const contentRepo = "example-owner/widget-shop"

const failure = [
  "tests/cart.test.ts:",
  "TypeError: undefined is not an object (evaluating 'cart.items.length')",
  "      at cartTotal (src/cart.ts:12:21)",
  "(fail) the total of a cart with no items is zero",
] as const

// A real log holds color codes. The tool removes them.
const red = (line: string) => `\u001b[31m${line}\u001b[0m`

const fullLog = [
  "bun test v1.4.4",
  "",
  failure[0],
  red(failure[1]),
  failure[2],
  red(failure[3]),
  "",
  " 11 pass",
  " 1 fail",
  'error: script "test" exited with code 1',
].join("\r\n")

const jobLogs: Record<string, string> = {
  "700000001": fullLog,
  "700000002": fullLog,
  "700000003": [failure[0], red(failure[1]), ...failure.slice(2)].join("\r\n"),
}

const sha = (digit: number) => String(digit).repeat(40)

const messages: Record<string, string> = {
  [sha(1)]: "Add the cart page",
  [sha(2)]: "Read the cart total in one place",
  [sha(3)]: "Rename the checkout button",
  [sha(4)]: "Count an empty cart as zero",
  [sha(5)]: "Simplify the cart total",
}

const cartFile = {
  filename: "src/cart.ts",
  status: "modified",
  additions: 0,
  deletions: 1,
  patch: [
    "@@ -10,4 +10,3 @@ export function cartTotal(cart: Cart) {",
    "-  if (!cart.items) return 0",
    "   if (cart.items.length === 0) return 0",
    "   return sum(cart.items)",
  ].join("\n"),
}

// The commits of each recorded compare, `base...head`.
const compares: Record<string, string[]> = {
  [`${sha(1)}...${sha(2)}`]: [sha(2)],
  [`${sha(1)}...${sha(3)}`]: [sha(2), sha(3)],
  [`${sha(4)}...${sha(5)}`]: [sha(5)],
}

/** One commit as the REST API gives it, with the fields that a tool can read. */
export function fakeCommit(id: string, message: string) {
  return {
    sha: id,
    commit: {
      message,
      author: {
        name: "Example Author",
        email: "author@example.com",
        date: "2026-11-28T08:50:00Z",
      },
    },
    author: { login: "example-author" },
  }
}

const notFound = () => Response.json({ message: "Not Found" }, { status: 404 })

export function addContentRoutes(github: FakeGitHub) {
  github.route("actions/jobs/:id/logs", ({ repo, params }) => {
    const log =
      repo === contentRepo && params.id !== undefined
        ? jobLogs[params.id]
        : undefined
    if (log === undefined) return notFound()
    return Response.redirect(
      github.download(() => new Response(log)),
      302,
    )
  })

  github.route("commits/:ref", ({ repo, params }) => {
    const id = params.ref
    const message =
      repo === contentRepo && id !== undefined ? messages[id] : undefined
    if (id === undefined || message === undefined) return notFound()
    return Response.json({ ...fakeCommit(id, message), files: [cartFile] })
  })

  github.route("compare/:range", ({ repo, params }) => {
    const ids =
      repo === contentRepo && params.range !== undefined
        ? compares[params.range]
        : undefined
    if (ids === undefined) return notFound()
    return Response.json({
      status: "ahead",
      total_commits: ids.length,
      commits: ids.map((id) => {
        const message = messages[id]
        if (message === undefined) throw new Error(`${id} has no message.`)
        return fakeCommit(id, message)
      }),
      files: [cartFile],
    })
  })
}
