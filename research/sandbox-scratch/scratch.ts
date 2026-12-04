// The scratch test of design B: claude in the Podman sandbox, before the
// spec change. One check per argument:
//
//   markers  CLAUDE.md, a subagent and a skill of the repo reach the model
//   hosttool a tool on the host (an SDK MCP server) works from claude in the
//            container, and the host imports the commit and keeps its SHA
//   resume   the claude process dies during a Bash call, and a resume goes on
//   cap      the proxy refuses a model and a request over the cap
//   bare     claude with and without --bare, with the placeholder in each
//            credential variable
//   memory   peak memory of a real task under a 2 GiB limit
//
// Usage: bun research/sandbox-scratch/scratch.ts <check> [out dir]

import { spawn, type ChildProcess } from "node:child_process"
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  createSdkMcpServer,
  query,
  tool,
  type Options,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk"

import { inRun, podman, sandbox } from "../tool-bench/harness"
import { closeRun } from "../tool-bench/suite"
import { tasks } from "../tool-bench/tasks"

const IMAGE = "localhost/agents-bench:2"
const GOLDEN = "bench-golden-pytest-dev__pytest-10356"
const MODEL = "claude-sonnet-5-5"
const check = process.argv[2] ?? ""
const out = process.argv[3] ?? mkdtempSync(join(tmpdir(), `scratch-${check}-`))
mkdirSync(out, { recursive: true })
const note = (line: string) => {
  console.log(line)
  appendFileSync(join(out, "notes.txt"), `${line}\n`)
}

async function startProxy(env: Record<string, string>) {
  const socketDir = join(out, `sock-${Date.now().toString(36)}`)
  const child = Bun.spawn(
    [
      "bun",
      join(import.meta.dir, "capproxy.ts"),
      socketDir,
      join(out, "proxy.log"),
    ],
    {
      env: { ...process.env, ...env },
      stdout: "pipe",
      stderr: "inherit",
    }
  )
  const reader = child.stdout.getReader()
  let text = ""
  while (!text.includes("\n")) {
    const { value, done } = await reader.read()
    if (done) throw new Error("the proxy stopped")
    text += new TextDecoder().decode(value)
  }
  return { socketDir, stop: () => child.kill() }
}

async function openBox(
  runId: string,
  socketDir: string,
  memoryMb = 2048,
  golden = GOLDEN
) {
  await closeRun(runId)
  await sandbox.copyVolume(golden, runId, IMAGE)
  await sandbox.create(runId, {
    image: IMAGE,
    limits: { memoryMb, cpus: 4, pids: 2048, diskMb: 20_000 },
    egress: { socketDir },
  })
  const r = await inRun(
    runId,
    "mkdir -p /work/.home /work/.claude-config && cd /work/repo && git status --short | head -3; git log --oneline -1"
  )
  note(`box ${runId}: ${r.stdout.trim()} ${r.stderr.trim()}`)
}

const word = () => Math.random().toString(36).slice(2, 8).toUpperCase()

async function addMarkers(runId: string) {
  const m = {
    claudeMd: `KIWI-${word()}`,
    agent: `PLUM-${word()}`,
    skill: `FIG-${word()}`,
  }
  const files: Record<string, string> = {
    "/work/repo/CLAUDE.md": `# Notes for agents\n\nThe project marker word is ${m.claudeMd}. Give it when someone asks for the project marker word.\n`,
    "/work/repo/.claude/agents/marker-agent.md": `---\nname: marker-agent\ndescription: Knows the secret subagent word. Ask it for the subagent word.\ntools: Read\n---\nYou know one secret word: ${m.agent}. When asked for the subagent word, reply with only that word.\n`,
    "/work/repo/.claude/skills/marker-word/SKILL.md": `---\nname: marker-word\ndescription: Gives the skill word of this project. Use it when asked for the skill word.\n---\nThe skill word is ${m.skill}. Reply with it.\n`,
  }
  for (const [path, text] of Object.entries(files)) {
    const r = await inRun(
      runId,
      `mkdir -p "$(dirname ${path})" && cat > ${path}`,
      text
    )
    if (r.code !== 0) throw new Error(`write ${path}: ${r.stderr}`)
  }
  return m
}

type Run = {
  messages: SDKMessage[]
  child: () => ChildProcess | undefined
  done: Promise<void>
}

// untilEnd: read the stream until claude closes it, not only to the first result.
function startClaude(
  runId: string,
  prompt: string,
  extra: Partial<Options> = {},
  untilEnd = false
): Run {
  const env = {
    PATH: "/work/.tools/bin:/usr/local/bin:/usr/bin:/bin",
    HOME: "/work/.home",
    LANG: "C.UTF-8",
    CLAUDE_CONFIG_DIR: "/work/.claude-config",
    ANTHROPIC_BASE_URL: "http://127.0.0.1:3128",
    ANTHROPIC_API_KEY: "placeholder-not-a-credential",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  }
  let child: ChildProcess | undefined
  const options: Options = {
    model: MODEL,
    maxTurns: 40,
    cwd: "/work/repo",
    env,
    settingSources: ["project"],
    strictMcpConfig: true,
    tools: ["Bash", "Read", "Edit", "Write", "Grep", "Glob", "Agent", "Skill"],
    skills: "all",
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    spawnClaudeCodeProcess: ({ args, env: childEnv }) => {
      const pass = Object.entries(childEnv).filter(
        ([n, v]) =>
          v !== undefined &&
          (n in env || /^(CLAUDE_|ANTHROPIC_|MCP_|MAX_|BASH_|DISABLE_)/.test(n))
      )
      child = spawn(
        "podman",
        [
          "exec",
          "-i",
          "--workdir=/work/repo",
          ...pass.flatMap(([n, v]) => ["-e", `${n}=${v}`]),
          `agents-run-${runId}`,
          "/usr/local/bin/claude",
          ...args,
        ],
        {
          cwd: tmpdir(),
          stdio: ["pipe", "pipe", "pipe"],
        }
      )
      return child as never
    },
    ...extra,
  }
  const messages: SDKMessage[] = []
  const done = (async () => {
    for await (const m of query({ prompt, options })) {
      messages.push(m)
      appendFileSync(join(out, "transcript.jsonl"), `${JSON.stringify(m)}\n`)
      // The first run hung after its result, so stop at the result.
      if (m.type === "result" && !untilEnd) break
    }
  })()
  return { messages, child: () => child, done }
}

const toolUses = (ms: SDKMessage[]) =>
  ms.flatMap((m) =>
    m.type === "assistant"
      ? (
          m.message.content as {
            type: string
            name?: string
            input?: unknown
          }[]
        )
          .filter((c) => c.type === "tool_use")
          .map((c) => `${c.name} ${JSON.stringify(c.input).slice(0, 160)}`)
      : []
  )
const result = (ms: SDKMessage[]) =>
  ms.find((m) => m.type === "result") as
    (SDKMessage & { type: "result" }) | undefined
const init = (ms: SDKMessage[]) =>
  ms.find((m) => m.type === "system" && m.subtype === "init") as
    Record<string, unknown> | undefined
const peak = async (runId: string) =>
  (
    await inRun(
      runId,
      "cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes"
    )
  ).stdout.trim()

async function markers() {
  const proxy = await startProxy({})
  const runId = "scratch-markers"
  await openBox(runId, proxy.socketDir)
  const m = await addMarkers(runId)
  note(`markers: ${JSON.stringify(m)}`)
  const run = startClaude(
    runId,
    "Answer three things, one per line. 1) The project marker word from your project instructions. 2) Ask the marker-agent subagent for the subagent word, and give its reply. 3) Use the marker-word skill and give the skill word. Do not read files under .claude yourself."
  )
  await run.done
  const i = init(run.messages)
  note(
    `init agents: ${JSON.stringify(i?.agents)} skills: ${JSON.stringify(i?.skills)} tools: ${JSON.stringify(i?.tools)}`
  )
  note(`tool uses:\n  ${toolUses(run.messages).join("\n  ")}`)
  const r = result(run.messages)
  const text = r && "result" in r ? String(r.result) : ""
  note(`result: ${r?.subtype} ${text.replaceAll("\n", " | ")}`)
  note(
    `CLAUDE.md ${text.includes(m.claudeMd)}, subagent ${text.includes(m.agent)}, skill ${text.includes(m.skill)}`
  )
  note(`peak memory: ${await peak(runId)}`)
  proxy.stop()
  await closeRun(runId)
}

async function hosttool() {
  const proxy = await startProxy({})
  const runId = "scratch-hosttool"
  await openBox(runId, proxy.socketDir)
  const host = join(out, "host-mirror.git")
  await Bun.$`git init --quiet --bare ${host}`
  // The bench clone is shallow, so a bundle of HEAD lacks the parents of its
  // oldest commits. The host repository gets the same shallow list. In the
  // real design the workspace is a clone of the host mirror, so the mirror
  // already has the base.
  const shallow = (
    await inRun(runId, "cat /work/repo/.git/shallow 2>/dev/null")
  ).stdout
  if (shallow.trim()) writeFileSync(join(host, "shallow"), shallow)
  let imported = ""
  const server = createSdkMcpServer({
    name: "host",
    tools: [
      tool(
        "import_work",
        "Takes the commit at HEAD of /work/repo to the host and returns its SHA. Commit your work first.",
        {},
        async () => {
          const b = await podman([
            "exec",
            `agents-run-${runId}`,
            "sh",
            "-c",
            "cd /work/repo && git bundle create --quiet /tmp/work.bundle HEAD && base64 -w0 /tmp/work.bundle",
          ])
          if (b.code !== 0)
            return {
              content: [{ type: "text", text: `bundle failed: ${b.stderr}` }],
              isError: true,
            }
          const file = join(out, "work.bundle")
          writeFileSync(file, Buffer.from(b.stdout, "base64"))
          await Bun.$`git -C ${host} bundle verify --quiet ${file}`.quiet()
          await Bun.$`git -C ${host} fetch --quiet --no-tags ${file} HEAD:refs/heads/approved`.quiet()
          imported = (
            await Bun.$`git -C ${host} rev-parse refs/heads/approved`.text()
          ).trim()
          return {
            content: [
              { type: "text", text: `The host has commit ${imported}.` },
            ],
          }
        }
      ),
    ],
  })
  const run = startClaude(
    runId,
    "Add a file NOTE.txt with the line 'scratch test' in the repo, commit it with git (author 'Scratch <scratch@example.com>'), then call the import_work tool and tell me the SHA it gives.",
    { mcpServers: { host: server } }
  )
  await run.done
  note(`init tools: ${JSON.stringify(init(run.messages)?.tools)}`)
  note(`tool uses:\n  ${toolUses(run.messages).join("\n  ")}`)
  const head = (
    await inRun(runId, "cd /work/repo && git rev-parse HEAD")
  ).stdout.trim()
  note(
    `sandbox HEAD ${head}, host imported ${imported}, same ${head === imported}`
  )
  // The sandbox moves its HEAD after the import. The approved ref on the host must not move.
  await inRun(
    runId,
    "cd /work/repo && echo later >> NOTE.txt && git -c user.name=x -c user.email=x@example.com commit -qam later"
  )
  const after = (
    await Bun.$`git -C ${host} rev-parse refs/heads/approved`.text()
  ).trim()
  note(
    `after a new sandbox commit, host approved ref ${after}, unchanged ${after === imported}`
  )
  const r = result(run.messages)
  note(
    `result: ${r?.subtype} ${r && "result" in r ? String(r.result).slice(0, 300) : ""}`
  )
  proxy.stop()
  await closeRun(runId)
}

async function resume() {
  const proxy = await startProxy({})
  const runId = "scratch-resume"
  await openBox(runId, proxy.socketDir)
  const first = startClaude(
    runId,
    // Not a plain sleep: the Bash tool of claude refuses a foreground sleep.
    "Run this exact command with the Bash tool, in the foreground, with a timeout of 120000 ms: timeout 40 tail -f /dev/null; echo finished > /work/repo/slept.txt\nThen tell me what slept.txt holds."
  )
  // Wait for the Bash call, then kill the host side of the claude process, as a crash of the service would.
  while (!toolUses(first.messages).some((t) => t.startsWith("Bash")))
    await Bun.sleep(500)
  await Bun.sleep(5000)
  const sessionId = (init(first.messages)?.session_id as string) ?? ""
  const list =
    'for p in /proc/[0-9]*; do printf "%s " ${p#/proc/}; tr "\\0" " " < $p/cmdline; echo; done'
  note(
    `processes before the kill:\n${(await inRun(runId, list)).stdout.replace(/^(\d+ \S+).*$/gm, (l) => l.slice(0, 160))}`
  )
  first.child()?.kill("SIGKILL")
  await first.done.catch((e) =>
    note(`first query ended: ${String(e).slice(0, 200)}`)
  )
  await Bun.sleep(2000)
  // The image has no ps, so list the processes through /proc.
  const ps = await inRun(runId, list)
  note(
    `processes after the kill:\n${ps.stdout.replace(/^(\d+ \S+).*$/gm, (l) => l.slice(0, 160))}`
  )
  // Clean up what the kill left, as the recovery would: stop claude and its children.
  await podman([
    "exec",
    `agents-run-${runId}`,
    "sh",
    "-c",
    "for p in /proc/[0-9]*; do case \"$(tr '\\0' ' ' < $p/cmdline)\" in *claude*|*tail\\ -f*) kill -9 ${p#/proc/};; esac; done; true",
  ])
  const ls = await inRun(
    runId,
    "ls -la /work/.claude-config/projects/*/ 2>&1 | tail -3; cat /work/repo/slept.txt 2>&1"
  )
  note(`session files and slept.txt:\n${ls.stdout}${ls.stderr}`)
  const second = startClaude(
    runId,
    "The service restarted while your last command ran, so the command may not have finished. Check the state of the workspace first, then finish the task.",
    { resume: sessionId },
    true
  )
  // The model may start the command in the background and end its turn. So read
  // on until claude closes the stream, for 150 s at most.
  const ended = await Promise.race([
    second.done.then(() => "claude closed the stream"),
    Bun.sleep(150_000).then(() => "no end of the stream after 150 s"),
  ])
  note(
    `after the resume: ${ended}, ${second.messages.filter((m) => m.type === "result").length} result message(s)`
  )
  note(
    `slept.txt: ${(await inRun(runId, "cat /work/repo/slept.txt 2>&1")).stdout.trim()}`
  )
  second.child()?.kill("SIGKILL")
  note(`resume session ${sessionId}`)
  note(`tool uses after resume:\n  ${toolUses(second.messages).join("\n  ")}`)
  for (const r of second.messages.filter((m) => m.type === "result"))
    note(
      `result: ${r.subtype} ${"result" in r ? String(r.result).slice(0, 300) : ""}`
    )
  proxy.stop()
  await closeRun(runId)
}

async function cap() {
  // Only the main model, and 3 model requests.
  const proxy = await startProxy({
    CAP_MODELS: process.env.CAP_MODELS ?? MODEL,
    CAP_REQUESTS: "3",
    CAP_STATUS: process.env.CAP_STATUS ?? "403",
  })
  const runId = `scratch-cap-${process.env.CAP_STATUS ?? "403"}`
  await openBox(runId, proxy.socketDir)
  const started = Date.now()
  const run = startClaude(
    runId,
    "List the files in the repo root with Bash, then count the lines of README.rst with Bash, then count the Python files under src with Bash, then summarize. Use one Bash call per step."
  )
  await run.done.catch((e) => note(`query threw: ${String(e).slice(0, 300)}`))
  const r = result(run.messages)
  note(
    `cap result after ${Math.round((Date.now() - started) / 1000)} s: ${r?.subtype} is_error=${r && "is_error" in r ? r.is_error : "?"} ${r && "result" in r ? String(r.result).slice(0, 300) : JSON.stringify(r && "errors" in r ? r.errors : "")}`
  )
  note(`tool uses:\n  ${toolUses(run.messages).join("\n  ")}`)
  proxy.stop()
  await closeRun(runId)
}

async function memory() {
  const proxy = await startProxy({})
  // SCRATCH_TASK names another task of the bench, for more samples.
  const id = process.env.SCRATCH_TASK ?? "pytest-dev__pytest-10356"
  const runId = `scratch-memory-${id.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`
  const task = tasks.find((t) => t.id.includes(id))
  if (!task) throw new Error("no task")
  note(`task ${task.id}`)
  await openBox(runId, proxy.socketDir, 2048, `bench-golden-${task.repo}`)
  if (task.setup) await inRun(runId, `set -e\n${task.setup}`)
  const started = Date.now()
  const run = startClaude(runId, task.prompt, { maxTurns: 150 })
  // memory.peak counts the file cache, which the kernel can free. So sample the
  // memory of the processes alone (anon) every 2 s, and keep the largest value.
  let anonPeak = 0
  let samples = 0
  const sampler = setInterval(async () => {
    const stat = (
      await inRun(runId, "grep -E '^anon ' /sys/fs/cgroup/memory.stat")
    ).stdout
    anonPeak = Math.max(anonPeak, Number(stat.split(" ")[1] ?? 0))
    samples++
  }, 2000)
  const timer = setTimeout(() => run.child()?.kill("SIGKILL"), 30 * 60_000)
  await run.done.catch((e) => note(`query threw: ${String(e).slice(0, 300)}`))
  clearTimeout(timer)
  clearInterval(sampler)
  note(
    `largest process memory (anon) in ${samples} samples, 2 s apart: ${anonPeak} bytes`
  )
  const r = result(run.messages)
  note(
    `memory task: ${r?.subtype} ${r?.num_turns} turns, ${Math.round((Date.now() - started) / 60_000)} min, $${r?.total_cost_usd?.toFixed(2)}`
  )
  note(`peak memory under 2 GiB: ${await peak(runId)} bytes`)
  note(
    `peak count of processes and threads: ${(await inRun(runId, "cat /sys/fs/cgroup/pids.peak")).stdout.trim()}`
  )
  const ev = await inRun(runId, "cat /sys/fs/cgroup/memory.events")
  note(`memory.events: ${ev.stdout.replaceAll("\n", " ")}`)
  proxy.stop()
  await closeRun(runId)
}

async function bare() {
  // Four starts of the plain claude CLI: with and without --bare, and the
  // placeholder in ANTHROPIC_API_KEY or in CLAUDE_CODE_OAUTH_TOKEN. The proxy
  // log says if a model request arrived, and under which auth header.
  const proxy = await startProxy({})
  const runId = "scratch-bare"
  await openBox(runId, proxy.socketDir)
  const log = join(out, "proxy.log")
  for (const flag of ["", "--bare"]) {
    for (const variable of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]) {
      const name = `${flag || "plain"}-${variable}`
      const before = (await Bun.file(log).exists())
        ? (await Bun.file(log).text()).split("\n").filter(Boolean).length
        : 0
      const env = {
        PATH: "/work/.tools/bin:/usr/local/bin:/usr/bin:/bin",
        HOME: `/work/.home-${name}`,
        CLAUDE_CONFIG_DIR: `/work/.config-${name}`,
        ANTHROPIC_BASE_URL: "http://127.0.0.1:3128",
        [variable]: "placeholder-not-a-credential",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost",
      }
      const r = await podman([
        "exec",
        "--workdir=/work/repo",
        ...Object.entries(env).flatMap(([n, v]) => ["-e", `${n}=${v}`]),
        `agents-run-${runId}`,
        "sh",
        "-c",
        `mkdir -p $HOME $CLAUDE_CONFIG_DIR && timeout 90 /usr/local/bin/claude ${flag} -p 'Reply with only the word OK.' --model ${MODEL} --max-turns 1 < /dev/null`,
      ])
      const lines = (await Bun.file(log).exists())
        ? (await Bun.file(log).text()).split("\n").filter(Boolean).slice(before)
        : []
      const seen = lines.map((l) => {
        const e = JSON.parse(l) as Record<string, unknown>
        return `${e.path} ${e.status} auth=${JSON.stringify(e.auth)}`
      })
      note(
        `${name}: exit ${r.code}, stdout ${JSON.stringify(r.stdout.trim().slice(0, 200))}, stderr ${JSON.stringify(r.stderr.trim().slice(0, 300))}`
      )
      note(`  proxy saw ${seen.length} request(s): ${seen.join("; ")}`)
    }
  }
  proxy.stop()
  await closeRun(runId)
}

const checks: Record<string, () => Promise<void>> = {
  markers,
  hosttool,
  resume,
  cap,
  bare,
  memory,
}
const fn = checks[check]
if (!fn)
  throw new Error(
    `usage: scratch.ts ${Object.keys(checks).join("|")} [out dir]`
  )
note(`== ${check} -> ${out}`)
await fn()
process.exit(0)
