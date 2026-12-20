// The start of the runner (runner issue 08, item 5). It opens the core on
// the data folder, then serves it on the Unix socket. `bun runner/main.ts`
// runs a runner by hand. Issue 07 adds the stop, the binary and the launch
// agent.
//
// - AGENTS_RUNNER_DATA: another data folder, for tests.
// - AGENTS_RUNNER_FAKE_SCRIPT: a JSON file `{ "start": FakeTurn, "resume":
//   FakeTurn }`. The core then plays it with the fake driver instead of
//   Claude Code, so a test needs no agent and no account.
import {
  approvalEventSchema,
  deltaEventSchema,
  resultEventSchema,
  storedEventBodySchema,
} from "@jrnxf/agents/chat/protocol"
import { mkdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { startRunner, type Runner, type RunnerOptions } from "./core/core"
import {
  claudeModes,
  isClaudeData,
  makeClaudeDriver,
  type ClaudeThreadOptions,
} from "./drivers/claude/driver"
import { makeFakeDriver, type FakeTurn } from "./drivers/fake"
import { runnerName } from "./identity"
import { guardFolder, startServer } from "./server/server"

/** The data folder of runner spec 5.2. */
function dataFolder(): string {
  return (
    process.env.AGENTS_RUNNER_DATA ??
    join(homedir(), "Library", "Application Support", "agents", "runner")
  )
}

const fakeStepSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("event"), event: storedEventBodySchema }),
  z.object({ kind: z.literal("live"), delta: deltaEventSchema }),
  z.object({
    kind: z.literal("saved"),
    data: z.record(z.string(), z.unknown()),
  }),
  z.object({ kind: z.literal("process"), pid: z.number().int().positive() }),
  z.object({
    kind: z.literal("approval"),
    request: approvalEventSchema.omit({ type: true, id: true, state: true }),
  }),
  z.object({ kind: z.literal("hold") }),
])

const fakeTurnSchema = z.object({
  steps: z.array(fakeStepSchema),
  result: resultEventSchema,
})

/** The file of AGENTS_RUNNER_FAKE_SCRIPT: the turn for each kind of request. */
const fakeScriptSchema = z.object({
  start: fakeTurnSchema,
  resume: fakeTurnSchema,
})

type FakeScript = { start: FakeTurn; resume: FakeTurn }

function readFakeScript(file: string): FakeScript {
  const parsed = fakeScriptSchema.safeParse(
    JSON.parse(readFileSync(file, "utf8")),
  )
  if (!parsed.success) {
    throw new Error(
      `The fake script ${file} has a wrong shape: ${z.prettifyError(parsed.error)}`,
    )
  }
  return parsed.data as FakeScript
}

function isClaudeMode(
  mode: string,
): mode is NonNullable<ClaudeThreadOptions["mode"]> {
  return claudeModes.modes.includes(mode)
}

function makeDriver(): RunnerOptions["makeDriver"] {
  const scriptFile = process.env.AGENTS_RUNNER_FAKE_SCRIPT
  if (scriptFile !== undefined && scriptFile !== "") {
    const script = readFakeScript(scriptFile)
    return ({ sink }) =>
      makeFakeDriver({ sink, script: ({ kind }) => script[kind] })
  }
  return ({ sink, place, data, settings, records }) =>
    makeClaudeDriver({
      sink,
      cwd: place.folder ?? homedir(),
      records,
      options: () => {
        const { model, permissionMode } = settings()
        return {
          ...(model === "" ? {} : { model }),
          ...(isClaudeMode(permissionMode) ? { mode: permissionMode } : {}),
        }
      },
      ...(data !== null && isClaudeData(data) ? { data } : {}),
    })
}

async function main() {
  const folder = dataFolder()
  // Private before the store opens in it: `mode` does not change a folder
  // that exists, so the guard sets 0700 on one that is wider.
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  guardFolder(folder)
  const driver = makeDriver()
  const name = await runnerName()
  const core: Runner = startRunner({ folder, makeDriver: driver })
  try {
    const server = startServer({ folder, core, name })
    console.log(`The runner serves ${server.path}.`)
  } catch (error) {
    core.stop()
    throw error
  }
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
