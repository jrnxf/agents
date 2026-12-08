// The service parts of a run whose `claude` runs in its Podman sandbox, for
// the live checks of tests/live/sandbox.live.ts (M4 3.1, 6.5, 6.9 to 6.11).
// It is platform/main.ts with a local bare repository in the place of
// GitHub: the mirror fetches from it, and the fake GitHub API writes the
// pull request of pr.open into it (tests/support/git-github.ts).
// startGitHubHarness is the same service with the real GitHub App, for
// tests/live/coding.live.ts.
//
// The plan token comes from the file whose path is in
// AGENTS_LIVE_PLAN_TOKEN_FILE, so the token never goes on a command line,
// or else from CLAUDE_CODE_OAUTH_TOKEN. Only the model proxy reads it, on
// the host. No log line, recording or container gets it. A check on a fake
// model API (modelUpstream) needs no token.

import { spawnSync } from "node:child_process"
import { generateKeyPairSync } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"

import {
  createAttachments,
  type Attachments,
} from "@/platform/attachments/service"
import { createAttachmentStore } from "@/platform/attachments/store"
import {
  createGitHubClient,
  type GitHubApp,
  type GitHubClient,
} from "@/platform/github/app"
import { createModelProxy, type ModelProxy } from "@/platform/model-proxy"
import { createMirrors, type MirrorOptions } from "@/platform/repo/mirror"
import { createExecutor, type Executor } from "@/platform/runs/executor"
import {
  createSdkRunner,
  type SdkRunnerDeps,
} from "@/platform/runtime/sdk-runner"
import { PostgresSessionStore } from "@/platform/runtime/session-store"
import {
  createEgress,
  createPodmanSandbox,
  sandboxName,
  type Sandbox,
} from "@/platform/sandbox"
import { startFakeGitHub, type FakeGitHub } from "@/tests/support/fake-github"
import { addGitRoutes, type GitGitHub } from "@/tests/support/git-github"

import type { Db } from "@/platform/db/pool"
import type { Agent } from "@/platform/define"
import type { Registry } from "@/platform/registry"
import type { Runner } from "@/platform/runtime/runner"

export const planVariable = "CLAUDE_CODE_OAUTH_TOKEN"
export const planFileVariable = "AGENTS_LIVE_PLAN_TOKEN_FILE"
export const REPOSITORY = "example/live"
export const MODEL = "claude-sonnet-5-5"

/** The token of the run, or undefined: then the live checks skip. */
export function planToken(): string | undefined {
  const file = process.env[planFileVariable]
  const value =
    file === undefined || file === "" || !existsSync(file)
      ? process.env[planVariable]
      : readFileSync(file, "utf8").trim()
  return value === undefined || value === "" ? undefined : value
}

// Runs git as the owner in `cwd`, and returns its output.
const git = (cwd: string, args: string[]) => {
  const result = spawnSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Owner",
      GIT_AUTHOR_EMAIL: "owner@example.com",
      GIT_COMMITTER_NAME: "Owner",
      GIT_COMMITTER_EMAIL: "owner@example.com",
    },
  })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")}: ${String(result.stderr)}`)
  }
  return String(result.stdout).trim()
}

/**
 * Makes the bare repository of `dir` with one commit on `main` that holds
 * `files`, by path.
 */
export function makeBareRepository(
  dir: string,
  files: Record<string, string>,
): string {
  const bare = join(dir, "github.git")
  const work = join(dir, "seed")
  mkdirSync(work, { recursive: true })
  git(dir, ["init", "--quiet", "--bare", "--initial-branch=main", bare])
  git(work, ["init", "--quiet", "--initial-branch=main"])
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(work, path)), { recursive: true })
    writeFileSync(join(work, path), content)
  }
  git(work, ["add", "-A"])
  git(work, ["commit", "--quiet", "-m", "The start of the repository"])
  git(work, ["push", "--quiet", bare, "main"])
  return bare
}

export type ServiceHarness = {
  executor: Executor
  /**
   * The uploads of the owner, as platform/main.ts makes them, but with no
   * free disk floor and no sweeper of old uploads.
   */
  attachments: Attachments
  runner: Runner
  sandbox: Sandbox
  modelProxy: ModelProxy
  /** The agents of the service, for a follow-up. */
  registry: Registry
  /** Each call of the sandbox that the checks watch, in order. */
  order: string[]
  /** What the hooks of the checks saw, by name. */
  logs: string[]
}

export type Harness = ServiceHarness & {
  github: FakeGitHub
  repo: GitGitHub
}

export type ServiceOptions = {
  db: Db
  agents: Agent[]
  dataDir: string
  instance: string
  /** Runs before a kill, a stop or a remove of the sandbox of a run. */
  before?: (step: SandboxStep, runId: string) => Promise<void>
  /** Hears each step of `order` as it happens. */
  onOrder?: (step: string) => void
  /** The query function of the SDK, to record the raw messages. */
  query?: SdkRunnerDeps["query"]
  /**
   * The URL of a fake Messages API (tests/live/fake-model-api.ts). The model
   * proxy sends the calls of the run there, with a fake token.
   */
  modelUpstream?: string
  /** The skills of the agent project, as `loadRegistry` reads them. */
  agentSkills?: Registry["agentSkills"]
}

export type HarnessOptions = ServiceOptions & { bare: string }

export type SandboxStep = "kill" | "stop" | "remove" | "removeContainer"

/** The service with the fake GitHub API on the bare repository `bare`. */
export function startHarness(options: HarnessOptions): Harness {
  const github = startFakeGitHub({ installed: [REPOSITORY] })
  const repo = addGitRoutes(github, options.bare, REPOSITORY)
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const client = createGitHubClient(
    { appId: 1, privateKey },
    { apiUrl: github.url },
  )
  const service = startService(options, client, {
    remoteUrl: () => options.bare,
  })
  return { ...service, github, repo }
}

/**
 * The service with the real GitHub App, as platform/main.ts makes it: the
 * mirror fetches from github.com with a read token of the App.
 */
export function startGitHubHarness(
  options: ServiceOptions & { app: GitHubApp },
): ServiceHarness & { client: GitHubClient } {
  const client = createGitHubClient(options.app)
  const service = startService(options, client, {
    token: (repository, signal) =>
      client.token(repository, { read: "contents" }, signal),
    refused: (repository, token) =>
      client.forget(repository, { read: "contents" }, token),
  })
  return { ...service, client }
}

function startService(
  options: ServiceOptions,
  client: GitHubClient,
  fetch: Pick<MirrorOptions, "token" | "refused" | "remoteUrl">,
): ServiceHarness {
  const token =
    options.modelUpstream === undefined ? planToken() : "fake-plan-token"
  if (token === undefined) {
    throw new Error(`Neither ${planFileVariable} nor ${planVariable} is set.`)
  }
  const { db, agents, dataDir, instance } = options
  const logs: string[] = []
  const log = (line: string) => {
    // A last guard: a line with the token never reaches the output.
    if (line.includes(token)) throw new Error("A log line held the token.")
    logs.push(line)
  }
  const registry: Registry = {
    list: () => agents,
    agents: () => agents,
    get: (id) => agents.find((agent) => agent.id === id),
    getAgent: (id) => agents.find((agent) => agent.id === id),
    source: () => undefined,
    ...(options.agentSkills && { agentSkills: options.agentSkills }),
  }
  const podman = createPodmanSandbox({
    instance,
    skillsDir: join(dataDir, "skills"),
  })
  const order: string[] = []
  const note = (step: string) => {
    order.push(step)
    options.onOrder?.(step)
  }
  const watched =
    (step: SandboxStep) =>
    async (runId: string): Promise<void> => {
      await options.before?.(step, runId)
      note(step)
      await podman[step](runId)
    }
  const sandbox: Sandbox = {
    ...podman,
    kill: watched("kill"),
    stop: watched("stop"),
    remove: watched("remove"),
    removeContainer: watched("removeContainer"),
    attach(runId, command, attachOptions) {
      note("attach")
      return podman.attach(runId, command, attachOptions)
    },
  }
  const egressDir = join(dataDir, "egress")
  const egress = createEgress({ dir: egressDir, instance })
  // The lines of the proxy go into the transcript, as in platform/main.ts.
  // A line comes only after a run starts, so the executor exists then.
  const modelProxy = createModelProxy({
    dir: egressDir,
    db,
    credentials: { planToken: token, apiKey: undefined },
    ...(options.modelUpstream === undefined
      ? {}
      : { upstream: options.modelUpstream }),
    log,
    onLine: (runId, line) => executor.serviceLine(runId, line),
  })
  const runner = createSdkRunner({
    sessionStore: new PostgresSessionStore(db),
    dataDir,
    credentials: { planToken: token, apiKey: undefined },
    // The env of the service, with no credential: the runner of the
    // sandbox path passes none of it to `claude`.
    sourceEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
    ...(options.query === undefined ? {} : { query: options.query }),
  })
  const attachments = createAttachments({
    db,
    registry,
    sandbox,
    log,
    store: createAttachmentStore({ db, dataDir, minFreeDiskGb: 0 }),
  })
  const executor: Executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log,
    sandbox,
    attachments,
    egress,
    modelProxy,
    github: client,
    mirrors: createMirrors({
      dir: join(dataDir, "mirrors"),
      ...fetch,
      log,
    }),
    sandboxLimits: { keepDays: 0 },
    budget: { planCeiling: 1, apiCreditMonthlyUsd: 0 },
    runner,
  })
  return {
    executor,
    attachments,
    runner,
    sandbox,
    modelProxy,
    registry,
    order,
    logs,
  }
}

/**
 * The tree of a commit in a git dir under the mirrors folder of `dataDir`.
 * The approved commit of pr.open is there, not on GitHub.
 */
export function mirrorTree(dataDir: string, commit: string): string {
  const dirs = readdirSync(join(dataDir, "mirrors"), { recursive: true })
    .map(String)
    .filter((path) => path === "HEAD" || path.endsWith("/HEAD"))
    .map((path) => join(dataDir, "mirrors", dirname(path)))
  for (const dir of dirs) {
    const found = spawnSync("git", [
      `--git-dir=${dir}`,
      "rev-parse",
      "--verify",
      "--quiet",
      `${commit}^{tree}`,
    ])
    if (found.status === 0) return String(found.stdout).trim()
  }
  throw new Error(`No mirror holds the commit ${commit}.`)
}

/**
 * A read of Podman that the Sandbox type has no call for: the cgroup of a
 * container, its processes, or a volume. It starts no container and changes
 * nothing, so the rule of M4 6.2 does not apply.
 */
export function probePodman(args: string[]) {
  // oxlint-disable-next-line agents/podman-boundary -- a read, see above
  return spawnSync("podman", args, { cwd: "/" })
}

/** The cgroup folder of the container of a run, or null with no container. */
export function cgroupOf(runId: string): string | null {
  const found = probePodman([
    "inspect",
    "--format",
    "{{.State.CgroupPath}}",
    sandboxName(runId),
  ])
  const path = String(found.stdout).trim()
  if (found.status !== 0 || path === "") return null
  return join("/sys/fs/cgroup", path)
}

export type Peaks = {
  memoryPeakMb: number
  maxAnonMb: number
  pidsPeak: number
  oomKills: number
  samples: number
}

const mb = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10

function readNumber(path: string): number | null {
  try {
    return Number(readFileSync(path, "utf8").trim())
  } catch {
    return null
  }
}

function readKey(path: string, key: string): number | null {
  try {
    const line = readFileSync(path, "utf8")
      .split("\n")
      .find((one) => one.startsWith(`${key} `))
    return line === undefined ? null : Number(line.split(" ")[1])
  } catch {
    return null
  }
}

/**
 * Samples the cgroup of the container of a run every 2 s, until stop().
 * memory.peak and pids.peak are the values of the last sample, so a peak in
 * the last 2 s before the container stops can be missed.
 */
export function samplePeaks(runId: string): { stop: () => Peaks } {
  const peaks: Peaks = {
    memoryPeakMb: 0,
    maxAnonMb: 0,
    pidsPeak: 0,
    oomKills: 0,
    samples: 0,
  }
  const sample = () => {
    const dir = cgroupOf(runId)
    if (dir === null) return
    const memoryPeak = readNumber(join(dir, "memory.peak"))
    const anon = readKey(join(dir, "memory.stat"), "anon")
    const pids = readNumber(join(dir, "pids.peak"))
    const oom = readKey(join(dir, "memory.events"), "oom_kill")
    if (memoryPeak === null) return
    peaks.samples += 1
    peaks.memoryPeakMb = Math.max(peaks.memoryPeakMb, mb(memoryPeak))
    peaks.maxAnonMb = Math.max(peaks.maxAnonMb, mb(anon ?? 0))
    peaks.pidsPeak = Math.max(peaks.pidsPeak, pids ?? 0)
    peaks.oomKills = Math.max(peaks.oomKills, oom ?? 0)
  }
  sample()
  const timer = setInterval(sample, 2000)
  return {
    stop() {
      sample()
      clearInterval(timer)
      return peaks
    },
  }
}

/** The command lines of the processes in the container of a run. */
export function processesOf(runId: string): string[] {
  // The image has no ps.
  const list =
    'for p in /proc/[0-9]*; do [ "${p#/proc/}" = "$$" ] && continue; tr "\\0" " " < "$p/cmdline" 2>/dev/null; echo; done'
  const found = probePodman(["exec", sandboxName(runId), "sh", "-c", list])
  if (found.status !== 0) return []
  return String(found.stdout)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.includes("/proc/[0-9]"))
}
