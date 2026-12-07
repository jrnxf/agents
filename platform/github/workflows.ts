// The workflow warning of the start form (M4 6.15, risk S12). A pull request
// of the coding agent comes from a branch of the same repository, so each
// workflow that the branch or the pull request starts runs with its secrets
// before the owner reviews. The service reads the files of
// `.github/workflows/` on the default branch with a Contents: read token and
// scans the text. No model reads them. The scan is a text match, not a YAML
// parse, so it can warn too often: the form says "may".

import { remember } from "../remember"

import type { GitHubClient } from "./app"

// The events that a branch of the agent or its pull request starts, with the
// secrets of the repository. `create` fires for the new branch, and
// `workflow_run` follows a run of another workflow and always gets the
// secrets (GitHub docs, "Events that trigger workflows"). `push` has its own
// check, for its branch filter.
const EVENTS = /\b(?:pull_request|pull_request_target|workflow_run|create)\b/
const PUSH = /\bpush\b/

// A top-level `on:` key, also quoted. YAML 1.1 reads a bare `on` as true,
// but GitHub reads it as the key, and so does this match.
const ON_KEY = /^["']?on["']?\s*:(.*)$/

// A top-level key: a line that starts with a letter or a quote.
const TOP_KEY = /^["'\w]/

// Each way to name a secret: `secrets.NAME`, `secrets['NAME']`, a name made
// at run time (`secrets[matrix.key]`), all of them through
// `toJSON(secrets)`, or a call of a reusable workflow with `secrets: inherit`.
const SECRET_NAME = /\bsecrets\s*(?:\.\s*([A-Za-z_]\w*)|\[\s*([^\]]*?)\s*\])/gi
const ALL_SECRETS = /\btoJSON\s*\(\s*secrets\s*\)|^\s*secrets\s*:\s*inherit\b/im

// The branches of the coding agent all start with this (runs/workspace.ts,
// tickets/claim-moves.ts).
const AGENT_BRANCH = "agent/"

/**
 * True when the text of one workflow file may run with a secret on a branch
 * or a pull request of the agent: its `on:` names an event of the warning,
 * and it names a secret other than `GITHUB_TOKEN`. GitHub gives
 * `GITHUB_TOKEN` to every run, so it alone does not warn.
 */
export function mayUseSecrets(text: string): boolean {
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    // A comment names nothing that runs. YAML needs a space before `#`.
    .filter((line) => !/^\s*#/.test(line))
  // A `#` in a step can be text, not a comment, so only the `on:` key drops
  // a trailing comment.
  const keys = lines.map((line) => line.replace(/\s+#.*$/, ""))
  return onEvents(keys) && namesSecret(lines.join("\n"))
}

// The text of the `on:` key, from its line to the next top-level key, and
// whether it names an event of the warning.
function onEvents(lines: readonly string[]): boolean {
  const start = lines.findIndex((line) => ON_KEY.test(line))
  if (start === -1) return false
  const section = [ON_KEY.exec(lines[start] ?? "")?.[1] ?? ""]
  for (const line of lines.slice(start + 1)) {
    if (TOP_KEY.test(line)) break
    section.push(line)
  }
  return EVENTS.test(eventNames(section)) || pushRuns(section)
}

// The event names of the section: the value on the `on:` line, and the keys
// or items at the first indent under it. A filter value such as a path or a
// branch name is not an event.
function eventNames(section: readonly string[]): string {
  const [inline = "", ...rest] = section
  const first = rest.find((line) => line.trim() !== "") ?? ""
  const indent = /^\s*/.exec(first)?.[0].length ?? 0
  const names = rest
    .filter((line) => (/^\s*/.exec(line)?.[0].length ?? 0) === indent)
    .map((line) => line.replace(/:.*$/, ""))
  return [inline, ...names].join("\n")
}

// Whether `push` is an event of the section that a branch of the agent
// starts. A block `push:` with a `branches` list that no agent branch
// matches, or with only a tag filter, does not run for it. So a deploy on
// `main` does not warn. Any other form of `push` counts. A pattern counts
// when its text before the first glob character can start an agent branch.
function pushRuns(section: readonly string[]): boolean {
  const at = section.findIndex((line) => /^\s+push\s*:\s*$/.test(line))
  if (at === -1) return PUSH.test(eventNames(section))
  const indent = /^\s*/.exec(section[at] ?? "")?.[0].length ?? 0
  const block: string[] = []
  for (const line of section.slice(at + 1)) {
    if (line.trim() !== "" && (/^\s*/.exec(line)?.[0].length ?? 0) <= indent) {
      break
    }
    block.push(line)
  }
  const text = block.join("\n")
  if (/\bbranches-ignore\s*:/.test(text)) return true
  const branches = filterPatterns(block, "branches")
  if (branches === null) return !/\btags(?:-ignore)?\s*:/.test(text)
  return branches.some((pattern) => {
    if (pattern.startsWith("!")) return false
    const glob = pattern.search(/[*?[+]/)
    // A `?` makes the character before it optional.
    const end =
      glob === -1 ? pattern.length : glob - Number(pattern[glob] === "?")
    const prefix = pattern.slice(0, Math.max(end, 0))
    return (
      prefix.startsWith(AGENT_BRANCH) ||
      (prefix !== pattern && AGENT_BRANCH.startsWith(prefix))
    )
  })
}

const unquote = (value: string) => value.trim().replace(/^["']|["']$/g, "")

// The patterns of a filter key in a `push:` block, as a flow list on the
// key line or a block list under it. Null when the key is not there.
function filterPatterns(
  block: readonly string[],
  key: string,
): string[] | null {
  const at = block.findIndex((line) =>
    new RegExp(`^\\s*${key}\\s*:`).test(line),
  )
  if (at === -1) return null
  const rest = (block[at] ?? "").replace(/^[^:]*:/, "").trim()
  if (rest !== "") {
    return rest
      .replace(/^\[|\]$/g, "")
      .split(",")
      .map(unquote)
  }
  const patterns: string[] = []
  for (const line of block.slice(at + 1)) {
    const item = /^\s*-\s*(.+)$/.exec(line)
    if (item === null) break
    patterns.push(unquote(item[1] ?? ""))
  }
  return patterns
}

function namesSecret(text: string): boolean {
  if (ALL_SECRETS.test(text)) return true
  for (const found of text.matchAll(SECRET_NAME)) {
    // A quoted index is a name. Any other index is made at run time.
    const name = found[1] ?? /^["'](.*)["']$/.exec(found[2] ?? "")?.[1]
    // Secret names have no case on GitHub.
    if (name?.toUpperCase() !== "GITHUB_TOKEN") return true
  }
  return false
}

/** The answer of one scan. */
export type WorkflowScan = {
  /** The head commit of the default branch that the scan read. */
  commit: string
  /** The names of the workflow files that may run with secrets, sorted. */
  files: string[]
}

// No data supports 1m: it trades a push that shows late against one GitHub
// call for each pick of a repository. A scan at one commit never changes,
// so it stays for a day and leaves the memory after.
const HEAD_MS = 60_000
const SCAN_MS = 24 * 60 * 60 * 1000

// The blob reads of one scan that run at once. GitHub asks for no more than
// 100 requests at once ("Rate limits for the REST API"), and 8 keeps a
// large folder well under that. No data supports 8 over another small
// number. GitHub lists up to 1000 entries of a folder.
const READS_AT_ONCE = 8

const fail = (repo: string, what: string, status: number) =>
  new Error(`GitHub answered ${status} to the ${what} of ${repo}.`)

/**
 * The scan of each repository, kept per repository and head commit. It
 * throws when GitHub gives an answer it cannot read, or when the App is not
 * installed on the repository. A failure is not kept.
 */
export function createWorkflowScanner(
  github: Pick<GitHubClient, "request">,
): (repo: string) => Promise<WorkflowScan> {
  const read = async (repo: string, path: string) => {
    const response = await github.request(repo, path)
    const body: unknown = await response.json().catch(() => null)
    return { status: response.status, body }
  }

  const head = remember(
    async (repo) => {
      const repository = await read(repo, "")
      const branch = (repository.body as { default_branch?: unknown } | null)
        ?.default_branch
      if (repository.status !== 200 || typeof branch !== "string") {
        throw fail(repo, "repository read", repository.status)
      }
      const ref = await read(
        repo,
        `git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`,
      )
      const sha = (ref.body as { object?: { sha?: unknown } } | null)?.object
        ?.sha
      // An empty repository has no branch and no workflow.
      if (ref.status === 404 || ref.status === 409) return ""
      if (ref.status !== 200 || typeof sha !== "string") {
        throw fail(repo, "branch read", ref.status)
      }
      return sha
    },
    HEAD_MS,
    { failMs: 0 },
  )

  const scan = remember(
    async (key) => {
      const [repo = "", commit = ""] = key.split("@")
      if (commit === "") return { commit, files: [] }
      const folder = await read(
        repo,
        `contents/.github/workflows?ref=${commit}`,
      )
      if (folder.status === 404) return { commit, files: [] }
      if (folder.status !== 200 || !Array.isArray(folder.body)) {
        throw fail(repo, "workflow folder read", folder.status)
      }
      const entries = (
        folder.body as { name?: unknown; type?: unknown; sha?: unknown }[]
      ).filter(
        (entry): entry is { name: string; type: "file"; sha: string } =>
          entry.type === "file" &&
          typeof entry.name === "string" &&
          typeof entry.sha === "string" &&
          /\.ya?ml$/i.test(entry.name),
      )
      const files: string[] = []
      let next = 0
      const worker = async () => {
        for (let entry = entries[next++]; entry; entry = entries[next++]) {
          // A blob, not the contents call: the contents call gives no text
          // for a file over 1MB.
          const blob = await read(repo, `git/blobs/${entry.sha}`)
          const content = (blob.body as { content?: unknown } | null)?.content
          if (blob.status !== 200 || typeof content !== "string") {
            throw fail(repo, `read of ${entry.name}`, blob.status)
          }
          const text = Buffer.from(content, "base64").toString("utf8")
          if (mayUseSecrets(text)) files.push(entry.name)
        }
      }
      await Promise.all(Array.from({ length: READS_AT_ONCE }, worker))
      return { commit, files: files.toSorted() }
    },
    SCAN_MS,
    { failMs: 0 },
  )

  // A name differs only in case for the same repository on GitHub.
  return async (repo) => {
    const key = repo.toLowerCase()
    return scan(`${key}@${await head(key)}`)
  }
}
