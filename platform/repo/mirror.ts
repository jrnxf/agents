// The mirror of a repository and the clone from it (M4 6.7, D12). The service
// keeps one bare repository for each repository that runs use, under the data
// folder. It fetches into it from GitHub, with a read token for that one
// repository in the env of that git process only, and gives the sandbox a
// bundle of the base commit. The
// service made the mirror, so its config and hooks are its own. The mirror is
// never checked out, and no git command of the service runs in a workspace.
//
// A fetch and a clone end at their signal: a cancel of the run, or a stop for
// a deploy, does not wait for them.

import { randomUUID } from "node:crypto"
import { mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, resolve } from "node:path"

import type { ToolSandbox } from "../define"
import { SandboxError } from "../sandbox/types"
import { follow, REPO } from "../tools/sandbox"

// The origin of the clone in the sandbox. It does not exist, and the image is
// read-only there, so `git push` and `git fetch` fail.
const NO_ORIGIN = "/nonexistent/origin"

// Where a clone is made. A clone that was cut off leaves them, and the next
// clone replaces them.
const CLONE_DIR = "/work/.clone"
const BUNDLE = "/work/.clone.bundle"

// Made when a clone is in place. The agent owns /work/repo and can remove or
// replace its .git, so only this file tells that a clone was made.
const CLONED = "/work/.repo-cloned"

// No data supports these two limits. The second is the most that one command
// in a sandbox may take (M4 6.9).
const GIT_TIMEOUT_MS = 10 * 60_000
const CLONE_TIMEOUT_SEC = 600

/** What the clone prints when a repository is there. */
const KEPT = "kept"

/** Far more than the `.git/HEAD` of a repository holds. */
const HEAD_BYTES = 4096

/** The most of the output of a failed command that an error holds. */
const ERROR_CHARS = 500

export type CloneRun = {
  agentId: string
  /** `owner/name` on GitHub. */
  repository: string
  runId: string
  /** The branch of the clone. */
  branch: string
  /** The commit of the first clone of the run. Null before that clone. */
  baseCommit: string | null
}

/** The base commit of a run, ready for its sandbox. */
export type Checkout = {
  baseCommit: string
  /**
   * Clones the base commit into `/work/repo` from a bundle, and returns true.
   * A repository that is there stays as it is, and the result is false.
   * Throws when the clone fails. No other clone may run in the sandbox at the
   * same time.
   */
  clone(sandbox: ToolSandbox, signal?: AbortSignal): Promise<boolean>
}

export type Mirrors = {
  /**
   * Puts the base commit of a run into the mirror of its repository. With no base
   * commit yet, that is the head of the default branch, which it fetches.
   */
  prepare(run: CloneRun, signal?: AbortSignal): Promise<Checkout>
}

export type MirrorOptions = {
  /** The folder of the mirrors, in the data folder. */
  dir: string
  /**
   * A read token for one repository (`owner/name`), made for this fetch. With
   * none, the fetch sends no credential.
   */
  token?: (repository: string, signal?: AbortSignal) => Promise<string>
  /**
   * Forgets a token that GitHub refused (a 401), so the next `token` call
   * makes a new one. GitHub can end a token before its hour, for example
   * after a revoke.
   */
  refused?: (repository: string, token: string) => void
  /** Where a repository is. Default: GitHub. A test gives a local one. */
  remoteUrl?: (repository: string) => string
  /** The time limit of one git command. */
  timeoutMs?: number
  log?: (message: string) => void
}

/** What one git process gets in its env to sign in, and what to hide. */
type Credential = {
  env: Record<string, string>
  secrets: string[]
}

// The token travels as a config value in the env, so it is in no argument and
// in no file. It goes to this URL only, and a redirect is not followed.
function credential(url: string, token: string): Credential {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64")
  return {
    env: {
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: `http.${url}.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
      GIT_CONFIG_KEY_1: "http.followRedirects",
      GIT_CONFIG_VALUE_1: "false",
    },
    secrets: [token, basic],
  }
}

// One line, as the reason of a failed run keeps only the first.
function oneLine(text: string, secrets: string[] = []): string {
  let clean = text
  for (const secret of secrets) clean = clean.replaceAll(secret, "***")
  return clean
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(" ")
    .slice(-ERROR_CHARS)
}

/** A git command that failed. `refused` is true when the server answered 401. */
class GitError extends Error {
  constructor(
    message: string,
    readonly refused: boolean
  ) {
    super(message)
    this.name = "GitError"
  }
}

// What git prints when the server refuses the credential: a 401 with no
// prompt to ask for another one.
const REFUSED =
  /Authentication failed|could not read (Username|Password)|returned error: 401/

type GitOptions = {
  timeoutMs: number
  signal?: AbortSignal
  signIn?: Credential
}

async function runGit(
  args: string[],
  { timeoutMs, signal, signIn }: GitOptions
): Promise<Uint8Array> {
  signal?.throwIfAborted()
  const child = Bun.spawn(["git", ...args], {
    cwd: tmpdir(),
    // Nothing of the env of the service, and no config of the host.
    env: {
      PATH: process.env.PATH ?? "",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      ...signIn?.env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    // Its own process group, so a kill also ends the helpers that git
    // starts. They hold its pipes and its env.
    detached: true,
  })
  const kill = () => {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      // Every process of the group has ended already.
    }
  }
  let late = false
  const timer = setTimeout(() => {
    late = true
    kill()
  }, timeoutMs)
  signal?.addEventListener("abort", kill, { once: true })
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).bytes(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    signal?.throwIfAborted()
    const command = args.find((arg) => !arg.startsWith("-")) ?? "git"
    if (late) {
      throw new Error(
        `git ${command} did not end within its time limit of ${timeoutMs / 1000} s.`
      )
    }
    if (exitCode !== 0) {
      throw new GitError(
        `git ${command} failed (${exitCode}): ${oneLine(stderr, signIn?.secrets)}`,
        REFUSED.test(stderr)
      )
    }
    return stdout
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", kill)
  }
}

/**
 * True when the sandbox holds a clone, as the clone keeps it: one that the
 * clone made, whatever the agent did to it since.
 */
export async function hasClone(sandbox: ToolSandbox): Promise<boolean> {
  // The agent can write the files, so the service takes only a little of them.
  // A clone of an older service has no marker, but has its .git/HEAD.
  for (const path of [CLONED, `${REPO}/.git/HEAD`]) {
    try {
      if ((await sandbox.readFile(path, HEAD_BYTES)) !== undefined) return true
    } catch (error) {
      if (error instanceof SandboxError && error.code === "too_large") {
        return true
      }
      throw error
    }
  }
  return false
}

async function cloneBundle(
  sandbox: ToolSandbox,
  from: { bundle: Uint8Array; ref: string; branch: string; commit: string },
  signal: AbortSignal | undefined
): Promise<boolean> {
  signal?.throwIfAborted()
  const callId = `clone-${randomUUID()}`
  await sandbox.writeFile(BUNDLE, from.bundle)
  await sandbox.exec(
    callId,
    [
      "set -e",
      `trap 'rm -rf ${CLONE_DIR} ${BUNDLE}' EXIT`,
      // It can hold the work of the agent.
      `if [ -e ${REPO} ]; then : > ${CLONED}; echo ${KEPT}; exit 0; fi`,
      `rm -rf ${CLONE_DIR}`,
      `git init --quiet ${CLONE_DIR}`,
      `cd ${CLONE_DIR}`,
      `git fetch --quiet --no-tags ${BUNDLE} '${from.ref}'`,
      `git checkout --quiet -B '${from.branch}' ${from.commit}`,
      `git remote add origin ${NO_ORIGIN}`,
      // The last step is one rename, so a repository that is there is a
      // complete clone.
      `mv ${CLONE_DIR} ${REPO}`,
      `: > ${CLONED}`,
    ].join("\n"),
    { timeoutSeconds: CLONE_TIMEOUT_SEC }
  )
  const status = await follow(sandbox, callId, CLONE_TIMEOUT_SEC, { signal })
  if (status.state === "ended" && status.exitCode === 0) {
    return status.output.trim() !== KEPT
  }
  const how =
    status.state === "ended" ? `exit code ${status.exitCode}` : "it was lost"
  throw new Error(
    `The clone of the repository in the sandbox failed (${how}): ${oneLine(status.output)}`
  )
}

// The result of the work, or the reason of the signal when that comes first.
function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined
): Promise<T> {
  if (signal === undefined) return work
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop))
  })
}

// The folder of the mirror of `owner/name`. GitHub names are not
// case-sensitive, so one repository has one mirror. A name of dots alone
// would leave the folder of the mirrors.
function mirrorPath(dir: string, repository: string): string {
  const [owner = "", name = ""] = repository.toLowerCase().split("/")
  const part = /^(?!\.+$)[\w.-]+$/
  if (
    !part.test(owner) ||
    !part.test(name) ||
    repository.split("/").length !== 2
  ) {
    throw new Error(`"${repository}" is not a repository name (owner/name).`)
  }
  return resolve(dir, owner, `${name}.git`)
}

export function createMirrors(options: MirrorOptions): Mirrors {
  const {
    dir,
    token,
    refused,
    remoteUrl = (repository) => `https://github.com/${repository}.git`,
    timeoutMs = GIT_TIMEOUT_MS,
    log = () => undefined,
  } = options

  // One git work at a time in each mirror: two runs on one repository can
  // start together, and git fails on the lock of the other one.
  const turns = new Map<string, Promise<unknown>>()
  function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (turns.get(key) ?? Promise.resolve()).then(work)
    turns.set(
      key,
      next.catch(() => undefined)
    )
    return next
  }

  async function prepare(
    run: CloneRun,
    signal: AbortSignal | undefined
  ): Promise<Checkout> {
    // A stop can come while the run waits for its turn.
    signal?.throwIfAborted()
    const mirror = mirrorPath(dir, run.repository)
    // The ref keeps the commit in the mirror, and a bundle needs a ref.
    const ref = `refs/runs/${run.runId}`
    const git = (args: string[], signIn?: Credential) =>
      runGit(args, { timeoutMs, signal, signIn })
    const inMirror = (args: string[], signIn?: Credential) =>
      git([`--git-dir=${mirror}`, ...args], signIn)
    const has = (commit: string) =>
      inMirror(["cat-file", "-e", `${commit}^{commit}`]).then(
        () => true,
        () => false
      )

    // One fetch into the ref, and once more with a new token when GitHub
    // refused the token, which the provider can have kept.
    const fetchRef = async (source: string, again = true): Promise<void> => {
      const url = remoteUrl(run.repository)
      const secret = await token?.(run.repository, signal)
      try {
        await inMirror(
          [
            "fetch",
            "--quiet",
            "--no-tags",
            "--no-write-fetch-head",
            // The maintenance runs below, with no token in its env.
            "--no-auto-maintenance",
            url,
            `+${source}:${ref}`,
          ],
          secret === undefined ? undefined : credential(url, secret)
        )
      } catch (error) {
        if (
          !again ||
          secret === undefined ||
          refused === undefined ||
          !(error instanceof GitError && error.refused)
        ) {
          throw error
        }
        refused(run.repository, secret)
        await fetchRef(source, false)
      }
    }

    await mkdir(dirname(mirror), { recursive: true, mode: 0o700 })
    // Safe on a mirror that exists. With no template it has no hooks.
    await git(["init", "--bare", "--quiet", "--template=", mirror])
    const { baseCommit } = run
    if (baseCommit === null || !(await has(baseCommit))) {
      await fetchRef("HEAD")
      // A force-push or a lost mirror: the base commit is no longer on the
      // default branch. GitHub can still give it by its id.
      if (baseCommit !== null && !(await has(baseCommit))) {
        try {
          await fetchRef(baseCommit)
        } catch (error) {
          throw new Error(
            `The base commit ${baseCommit} of the run is not on ${run.repository} any more, so its workspace cannot be made again: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error }
          )
        }
      }
      await inMirror(["maintenance", "run", "--auto", "--quiet"]).catch(
        (error: Error) => log(`The care of a mirror failed: ${error.message}`)
      )
    }
    // The commit of the first clone, also when the default branch moved.
    if (baseCommit !== null) await inMirror(["update-ref", ref, baseCommit])
    const commit = new TextDecoder()
      .decode(await inMirror(["rev-parse", "--verify", `${ref}^{commit}`]))
      .trim()
    const bundle = await inMirror(["bundle", "create", "--quiet", "-", ref])
    return {
      baseCommit: commit,
      clone: (sandbox, stop) =>
        cloneBundle(sandbox, { bundle, ref, branch: run.branch, commit }, stop),
    }
  }

  return {
    prepare: (run, signal) =>
      untilAborted(
        inTurn(mirrorPath(dir, run.repository), () => prepare(run, signal)),
        signal
      ),
  }
}
