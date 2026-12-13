// The resume check against the real model API (credential health spec 4.5,
// issue 03). A made-up plan token must get a 401, so a dead token keeps the
// pool paused. The real plan token must get a 2xx, so a new token resumes
// it. count_tokens makes no model output, so the check costs no tokens.
//
// The credential: CLAUDE_CODE_OAUTH_TOKEN. The stored login of the machine
// gives the CLI a token, but not this test, so with no variable the 2xx
// test is skipped. No test prints a token.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { createRun, moveRun } from "@/platform/db/runs"
import { createCredentialHealth } from "@/platform/runs/credential-health"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

const planToken = process.env.CLAUDE_CODE_OAUTH_TOKEN

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  const url = await postgres.createDatabase()
  await migrate(url)
  db = createDb(url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

async function pausedHealth(token: string) {
  const health = createCredentialHealth({
    db,
    credentials: { planToken: token },
  })
  await health.recover()
  if (health.paused("plan") === null) {
    const run = await createRun(db, {
      agentId: "live-credential",
      trigger: { kind: "manual" },
      title: "Refused run",
      pool: "plan",
    })
    await moveRun(db, run.id, "running")
    await moveRun(db, run.id, "succeeded")
    await health.pause("plan", {
      runId: run.id,
      cause: {
        layer: "model_api",
        status: 401,
        errorType: "authentication_error",
        upstreamRequestId: null,
        requestId: null,
        limits: [],
      },
    })
  }
  return health
}

test("a made-up plan token gets a 401 and keeps the pause", async () => {
  const health = await pausedHealth(`sk-ant-oat01-made-up-${Date.now()}`)
  try {
    const checked = await health.check("plan", "owner")
    expect(checked.result).toBe("401")
    expect(checked.paused).not.toBeNull()
  } finally {
    health.close()
  }
}, 30_000)

test.skipIf(planToken === undefined || planToken === "")(
  "the real plan token gets a 2xx and resumes the pool",
  async () => {
    const health = await pausedHealth(planToken ?? "")
    try {
      const checked = await health.check("plan", "owner")
      expect(checked.result).toMatch(/^2\d\d$/)
      expect(checked.paused).toBeNull()
    } finally {
      health.close()
    }
  },
  30_000,
)
