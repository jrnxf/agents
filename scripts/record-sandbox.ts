// Records the SDK message stream of a real run whose `claude` runs in its
// Podman sandbox with its built-in tools (M4 8), as a test fixture.
// Usage: AGENTS_LIVE_PLAN_TOKEN_FILE=<path> bun run scripts/record-sandbox.ts [--raw <folder>]
//
// It runs one agent of tests/live through the live harness: the real model
// proxy, the real sandbox image and a local bare repository. Only the model
// proxy reads the plan token, on the host. The stream is scrubbed
// (scripts/scrub.ts) and written to tests/fixtures/sdk/sandbox-builtins.jsonl.
// The script refuses to write a file with a leak or the token. --raw also
// writes the unscrubbed stream to a folder outside the repository.
//
// While the run is live, it also reads the files of the live-output wrapper
// (sandbox/live-output) in the container each second, and prints when their
// size grows, as the proof that the output of a running command reaches them.

import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { migrate } from "../platform/db/migrate"
import { readModelSpend } from "../platform/db/model-requests"
import { createDb } from "../platform/db/pool"
import { getRun, readEventsAfter } from "../platform/db/runs"
import { sandboxName } from "../platform/sandbox"
import { startPostgres } from "../platform/testing/postgres"
import { builtinsAgent, builtinsFiles } from "../tests/live/sandbox-agents"
import {
  makeBareRepository,
  planToken,
  probePodman,
  startHarness,
} from "../tests/live/sandbox-harness"
import { testInstance } from "../tests/support/sandbox"
import { createScrubber, findLeaks } from "./scrub"

const name = "sandbox-builtins"
const fixture = join(
  import.meta.dir,
  "..",
  "tests",
  "fixtures",
  "sdk",
  `${name}.jsonl`,
)
const rawAt = process.argv.indexOf("--raw")
const rawDir = rawAt >= 0 ? process.argv[rawAt + 1] : undefined

const token = planToken()
if (token === undefined) {
  console.error(
    "Set AGENTS_LIVE_PLAN_TOKEN_FILE to the path of the plan token file.",
  )
  process.exit(1)
}

const messages: SDKMessage[] = []
const tapped: typeof query = (params) => {
  const run = query(params)
  const iterate = run[Symbol.asyncIterator].bind(run)
  run[Symbol.asyncIterator] = async function* () {
    for await (const message of { [Symbol.asyncIterator]: iterate }) {
      messages.push(message)
      yield message
    }
  }
  return run
}

const postgres = await startPostgres()
const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "record-sandbox-")))
let exitCode = 0
try {
  const url = await postgres.createDatabase()
  await migrate(url)
  const db = createDb(url)
  const bare = makeBareRepository(dataDir, builtinsFiles)
  const harness = startHarness({
    db,
    agents: [builtinsAgent],
    dataDir,
    bare,
    instance: testInstance(),
    query: tapped,
  })
  const run = await harness.executor.submit({
    agentId: builtinsAgent.id,
    trigger: { kind: "manual" },
  })
  const started = Date.now()
  const sizes = new Map<string, number>()
  for (;;) {
    const state = (await getRun(db, run.id))?.state
    if (state !== undefined && !["queued", "running"].includes(state)) {
      console.log(`run ${state}`)
      break
    }
    const found = probePodman([
      "exec",
      sandboxName(run.id),
      "sh",
      "-c",
      'cd /work/logs/live 2>/dev/null || exit 0; for f in *.command; do [ -e "$f" ] || continue; printf "%s\\t%s\\t" "$f" "$(wc -c < "${f%.command}.output")"; head -c 600 "$f" | tr "\\n" " "; echo; done',
    ])
    for (const line of String(found.stdout).split("\n")) {
      const [file, size, command] = line.split("\t")
      if (file === undefined || size === undefined) continue
      if (sizes.get(file) !== Number(size)) {
        if (!sizes.has(file)) console.log(`command file ${file}: ${command}`)
        sizes.set(file, Number(size))
        const at = ((Date.now() - started) / 1000).toFixed(1)
        console.log(`${at}s output of ${file}: ${size} bytes`)
      }
    }
    await Bun.sleep(1000)
  }
  const events = await readEventsAfter(db, run.id, 0)
  const tools = events.flatMap((event) =>
    event.type === "tool.input" ? [event.toolName] : [],
  )
  const spend = await readModelSpend(db, run.id)
  console.log(`tools ${JSON.stringify(tools)}`)
  console.log(`spend ${spend.usd.toFixed(4)} USD in ${spend.requests} requests`)
  console.log(`messages ${messages.length}`)

  if (rawDir !== undefined) {
    mkdirSync(rawDir, { recursive: true })
    writeFileSync(
      join(rawDir, `${name}.jsonl`),
      messages.map((message) => JSON.stringify(message)).join("\n") + "\n",
    )
  }
  const scrub = createScrubber({
    paths: [{ real: dataDir, invented: "/home/user/data" }],
  })
  const text =
    messages.map((message) => JSON.stringify(scrub(message))).join("\n") + "\n"
  const leaks = findLeaks(text)
  if (text.includes(token)) leaks.push("the plan token")
  if (leaks.length > 0) {
    console.error(`Not written, leaks: ${leaks.join(", ")}`)
    exitCode = 1
  } else {
    writeFileSync(fixture, text)
    console.log(`wrote ${fixture}`)
  }
  await harness.executor.close()
  for (const entry of await harness.sandbox.list()) {
    await harness.sandbox.remove(entry.runId)
  }
  await harness.github.stop()
  await db.close()
} finally {
  await postgres.stop()
  rmSync(dataDir, { recursive: true, force: true })
}
process.exit(exitCode)
