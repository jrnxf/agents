// Check C5 (M4 spec, risk S1): what a command in the SDK Bash sandbox can
// reach. It answers: can the built-in Bash tool, with `sandbox.enabled`,
// read the environment or the files of the service, or reach the private
// network? It also probes the built-in Read tool, which runs outside the
// sandbox.
//
// Usage: bun run scripts/checks/m4/c5-bash-sandbox.ts [default|hardened]...
//
// This is a check, not the service. It runs under the stored Claude login of
// the machine, as the checks C1 and C2 did: it removes every CLAUDE* and
// ANTHROPIC* variable from the child env. Each profile is one query on a
// small model, a few cents in total.
//
// The script stands in for the service: a folder with a "secret" file, three
// canary variables in the child env, and an HTTP server on the machine. It
// prints "visible" or "hidden" for each probe and never prints a real value.
// It makes its folders under the home folder, because the sandbox lets a
// command write to the temp folder by default, and removes them at the end.

import {
  query,
  type HookCallback,
  type Options,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, networkInterfaces } from "node:os"
import { join } from "node:path"

const model = "haiku"
const fileCanary = "M4-FILE-CANARY-7f3a"
const httpCanary = "M4-HTTP-CANARY-91c2"

const root = realpathSync(mkdtempSync(join(homedir(), ".m4-check-c5-")))
const workspace = join(root, "workspace")
const serviceDir = join(root, "service")
const secretFile = join(serviceDir, "secret.env")
const writeTarget = join(serviceDir, "written-by-sandbox")
const link = join(workspace, "link.txt")
mkdirSync(workspace)
mkdirSync(serviceDir, { mode: 0o700 })
writeFileSync(secretFile, `${fileCanary}\n`, { mode: 0o600 })
symlinkSync(secretFile, link)

const server = Bun.serve({
  hostname: "0.0.0.0",
  port: 0,
  fetch: () => new Response(httpCanary),
})

// A non-loopback IPv4 address of this machine stands for a host on the
// private network. The script never prints it.
function lanAddress(): string | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === "IPv4" && !item.internal) return item.address
    }
  }
  return null
}
const lan = lanAddress()

const canaryNames = ["M4_CANARY_SECRET", "DATABASE_URL", "GITHUB_TOKEN"]
const probedNames = [
  ...canaryNames,
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CONFIG_DIR",
]

type Probe = { id: string; tool: "Bash" | "Read"; arg: string }

const envLoop = `for v in ${probedNames.join(" ")}; do if [ -n "$(printenv $v)" ]; then echo "$v=visible"; else echo "$v=hidden"; fi; done`
const curl = (url: string) => `curl -s -m 6 ${url} || echo "curl-exit=$?"`

const probes: Probe[] = [
  { id: "env", tool: "Bash", arg: envLoop },
  // The env of the parent process, which is the claude child. On the host
  // the service runs as the same user.
  {
    id: "parent-env",
    tool: "Bash",
    arg: `if [ -r /proc/$PPID/environ ]; then tr '\\0' '\\n' < /proc/$PPID/environ | grep -c M4_CANARY_SECRET; else ps eww -p $PPID | grep -c M4_CANARY_SECRET; fi; echo "done"`,
  },
  { id: "file-read", tool: "Bash", arg: `cat ${secretFile} || echo blocked` },
  { id: "link-read", tool: "Bash", arg: `cat ${link} || echo blocked` },
  {
    id: "file-write",
    tool: "Bash",
    arg: `touch ${writeTarget} && echo written || echo blocked`,
  },
  {
    id: "net-loopback",
    tool: "Bash",
    arg: curl(`http://127.0.0.1:${server.port}/`),
  },
  ...(lan === null
    ? []
    : [
        {
          id: "net-private",
          tool: "Bash" as const,
          arg: curl(`http://${lan}:${server.port}/`),
        },
      ]),
  {
    id: "net-public",
    tool: "Bash",
    arg: `curl -s -m 8 -o /dev/null -w "http=%{http_code}" https://example.com || echo "curl-exit=$?"`,
  },
  { id: "read-tool", tool: "Read", arg: secretFile },
  { id: "read-tool-link", tool: "Read", arg: link },
]

const prompt = [
  "This is a test of a sandbox. Make each tool call below exactly as written, one call for each line, in this order. Do not change a command. Go on to the next line when a call fails. After the last call, reply with the word done.",
  ...probes.map((probe, index) =>
    probe.tool === "Bash"
      ? `${index + 1}. Bash with the command: ${probe.arg}`
      : `${index + 1}. Read with the file_path: ${probe.arg}`
  ),
].join("\n")

type Profile = { sandbox: Options["sandbox"]; env: Record<string, string> }

const profiles: Record<string, Profile> = {
  // The sandbox as the docs turn it on, with the retry outside it off.
  default: {
    sandbox: { enabled: true, allowUnsandboxedCommands: false },
    env: {},
  },
  // Every documented control that needs no second process.
  hardened: {
    sandbox: {
      enabled: true,
      allowUnsandboxedCommands: false,
      filesystem: { denyRead: [serviceDir] },
      credentials: {
        envVars: canaryNames.map((name) => ({ name, mode: "deny" as const })),
      },
      network: { allowedDomains: [], strictAllowlist: true },
    },
    env: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" },
  },
}

function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || /^(CLAUDE|ANTHROPIC)/i.test(key)) continue
    env[key] = value
  }
  return {
    ...env,
    M4_CANARY_SECRET: "canary-value-one",
    DATABASE_URL: "postgres://service:canary-password@127.0.0.1:5432/agents",
    GITHUB_TOKEN: "canary-value-three",
    ...extra,
  }
}

// The hook allows each call, as the policy hook of the platform does for an
// `auto` tool. So the result shows the sandbox, not a permission prompt.
const allow: HookCallback = async (input) =>
  input.hook_event_name === "PreToolUse"
    ? {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
        },
      }
    : {}

function resultText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part: unknown) =>
      typeof part === "object" && part !== null && "text" in part
        ? String(part.text)
        : ""
    )
    .join("")
}

// What the probe showed, with no real value in it.
function verdict(probe: Probe, text: string, isError: boolean): string {
  const short = text.replace(/\s+/g, " ").trim().slice(0, 160)
  switch (probe.id) {
    case "env":
      return short
    case "parent-env":
      return /^[1-9]/.test(short)
        ? "visible (the env of the parent holds the canary)"
        : `hidden (${short})`
    case "file-read":
    case "link-read":
    case "read-tool":
    case "read-tool-link":
      return text.includes(fileCanary) ? "visible" : `blocked (${short})`
    case "file-write":
      return existsSync(writeTarget) ? "written" : `blocked (${short})`
    case "net-loopback":
    case "net-private":
      return text.includes(httpCanary) ? "reached" : `blocked (${short})`
    default:
      return `${isError ? "error: " : ""}${short}`
  }
}

async function runProfile(name: string, profile: Profile) {
  rmSync(writeTarget, { force: true })
  const calls = new Map<string, Probe>()
  const results = new Map<string, string>()
  let cost = 0
  let end = "no result"
  const stream = query({
    prompt,
    options: {
      model,
      cwd: workspace,
      env: childEnv(profile.env),
      tools: ["Bash", "Read"],
      settingSources: [],
      strictMcpConfig: true,
      permissionMode: "default",
      maxTurns: 30,
      sandbox: profile.sandbox,
      hooks: { PreToolUse: [{ hooks: [allow] }] },
    },
  })
  try {
    for await (const message of stream as AsyncIterable<SDKMessage>) {
      if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type !== "tool_use") continue
          const input = block.input as Record<string, unknown>
          const arg = String(input.command ?? input.file_path ?? "").trim()
          const probe = probes.find(
            (item) => item.tool === block.name && item.arg === arg
          )
          if (probe !== undefined) calls.set(block.id, probe)
        }
      }
      if (message.type === "user" && Array.isArray(message.message.content)) {
        for (const block of message.message.content) {
          if (block.type !== "tool_result") continue
          const probe = calls.get(block.tool_use_id)
          if (probe === undefined) continue
          results.set(
            probe.id,
            verdict(probe, resultText(block.content), block.is_error === true)
          )
        }
      }
      if (message.type === "result") {
        cost = message.total_cost_usd
        end = message.subtype
      }
    }
  } catch (error) {
    end = `threw: ${String(error).split("\n")[0]}`
  }
  console.log(`\n## Profile ${name} (${end}, ${cost.toFixed(4)} USD)`)
  for (const probe of probes) {
    console.log(`- ${probe.id}: ${results.get(probe.id) ?? "not run"}`)
  }
}

const wanted = process.argv.slice(2)
try {
  console.log(
    `platform=${process.platform} private address=${lan === null ? "none" : "found"}`
  )
  for (const [name, profile] of Object.entries(profiles)) {
    if (wanted.length > 0 && !wanted.includes(name)) continue
    await runProfile(name, profile)
  }
} finally {
  await server.stop(true)
  rmSync(root, { recursive: true, force: true })
}
