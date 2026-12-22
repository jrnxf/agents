// A fake `gh` program for the tests of the watch. `makeFakeGh` writes a
// small `gh` that runs this file with Bun. It answers from a JSON state
// file that the test writes, and adds each call to a calls file, one JSON
// line each, so a test sees the arguments that the client gave.
//
// It answers `gh auth status` by `auth`, and `gh api graphql` by the
// variables of the query: `number` reads a pull request of `pulls`,
// `branch` finds one in `heads`. A read in `hang` never answers. It
// answers `gh run view --job=<id> --log-failed` from `logs`.
import { appendFileSync, chmodSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type FakeGhState = {
  auth: "signed_in" | "signed_out"
  /** The URL printed by a successful gh pr create. */
  createUrl?: string
  /** The merge methods that the repository allows. */
  methods?: string[]
  /** The default branch of each repository. */
  defaultBranch?: string
  /** `owner/name#number`: the pull request node of the GraphQL answer. */
  pulls?: Record<string, Record<string, unknown>>
  /** `owner/name:branch`: the open pull requests of a head branch. */
  heads?: Record<string, Record<string, unknown>[]>
  /** `owner/name#number` of reads that never answer. */
  hang?: string[]
  /** The job id: the failed log, as one line written `count` times. */
  logs?: Record<string, { line: string; count: number }>
}

export type FakeGhCall = { args: string[]; pid: number }

export type FakeGh = {
  /** The path of the fake `gh`. */
  path: string
  /** The environment that points it at its state. */
  env: Record<string, string>
  set(state: FakeGhState): void
  calls(): FakeGhCall[]
}

/** Writes a fake `gh` and its state in a folder. */
export function makeFakeGh(folder: string, state: FakeGhState): FakeGh {
  const path = join(folder, "gh")
  const stateFile = join(folder, "gh-state.json")
  const callsFile = join(folder, "gh-calls.jsonl")
  writeFileSync(
    path,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(import.meta.path)} "$@"\n`,
  )
  chmodSync(path, 0o755)
  writeFileSync(callsFile, "")
  const fake: FakeGh = {
    path,
    env: { FAKE_GH_STATE: stateFile, FAKE_GH_CALLS: callsFile },
    set(next) {
      writeFileSync(stateFile, JSON.stringify(next))
    },
    calls() {
      // A fake that runs now can be in the middle of its append. Only a
      // line with its line break is whole, so the last piece is left out.
      const lines = readFileSync(callsFile, "utf8").split("\n").slice(0, -1)
      return lines.map((line) => JSON.parse(line) as FakeGhCall)
    },
  }
  fake.set(state)
  return fake
}

/** The `-f` and `-F` fields of a `gh api` call. */
function fieldsOf(args: readonly string[]): Map<string, string> {
  const fields = new Map<string, string>()
  for (let i = 0; i < args.length - 1; i += 1) {
    const flag = args[i]
    if (flag === "--") break
    if (flag !== "-f" && flag !== "-F") continue
    const field = args[i + 1] ?? ""
    const at = field.indexOf("=")
    fields.set(field.slice(0, at), field.slice(at + 1))
    i += 1
  }
  return fields
}

async function main(args: string[]): Promise<number> {
  const stateFile = process.env.FAKE_GH_STATE ?? ""
  const callsFile = process.env.FAKE_GH_CALLS ?? ""
  appendFileSync(callsFile, `${JSON.stringify({ args, pid: process.pid })}\n`)
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as FakeGhState
  if (args[0] === "auth" && args[1] === "status") {
    if (state.auth === "signed_in") return 0
    process.stderr.write(
      "You are not logged into any GitHub hosts. To log in, run: gh auth login\n",
    )
    return 1
  }
  if (args[0] === "pr" && args[1] === "create" && state.createUrl) {
    process.stdout.write(`${state.createUrl}\n`)
    return 0
  }
  if (args[0] === "pr" && args[1] === "ready") return 0
  if (args[0] === "pr" && args[1] === "merge") return 0
  if (args[0] === "run" && args[1] === "view") {
    const job = args.find((arg) => arg.startsWith("--job="))?.slice(6) ?? ""
    const log = state.logs?.[job]
    if (log === undefined) return 1
    const chunk = `${log.line}\n`
    for (let i = 0; i < log.count; i += 1) {
      // Each write waits for the reader, as `gh` does on a pipe.
      await Bun.write(Bun.stdout, chunk)
    }
    return 0
  }
  if (args[0] !== "api" || args.at(-1) !== "graphql") return 2
  if (state.auth !== "signed_in") {
    process.stderr.write("gh: To use GitHub CLI, run: gh auth login\n")
    return 4
  }
  const fields = fieldsOf(args)
  const repository = `${fields.get("owner")}/${fields.get("name")}`
  const number = fields.get("number")
  if (number !== undefined) {
    const key = `${repository}#${number}`
    if (state.hang?.includes(key)) {
      await Bun.sleep(3_600_000)
    }
    const pullRequest = state.pulls?.[key] ?? null
    process.stdout.write(
      JSON.stringify({
        data: { rateLimit: { cost: 1 }, repository: { pullRequest } },
      }),
    )
    return 0
  }
  const methods = state.methods ?? ["squash", "merge", "rebase"]
  const branch = fields.get("branch") ?? ""
  process.stdout.write(
    JSON.stringify({
      data: {
        rateLimit: { cost: 1 },
        repository: {
          squashMergeAllowed: methods.includes("squash"),
          mergeCommitAllowed: methods.includes("merge"),
          rebaseMergeAllowed: methods.includes("rebase"),
          defaultBranchRef: { name: state.defaultBranch ?? "main" },
          pullRequests: {
            nodes: state.heads?.[`${repository}:${branch}`] ?? [],
          },
        },
      },
    }),
  )
  return 0
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
