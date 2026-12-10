// The bug: the model pick of a ticket run failed with error_max_turns, so
// the run fell back to the default model. The router gets its answer from
// the StructuredOutput tool of `claude`. When the model answers in text
// first, `claude` asks it again to call that tool, and that is a second
// turn. With one turn, the pick failed.
//
// This check runs the real router call and the real `claude` on a fake
// Messages API (fake-model-api.ts) that answers in text first and calls
// StructuredOutput only when asked again. It costs nothing and needs no
// token.
//
// Run: bun run test:live model-pick

import { query } from "@anthropic-ai/claude-agent-sdk"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  lastUser,
  startFakeModelApi,
  userText,
  type FakeModelApi,
} from "./fake-model-api"
import {
  ROUTER_TIMEOUT_MS,
  routerPrompt,
  routerSchema,
} from "@/platform/model-pick/router"
import { createSdkRouterCall } from "@/platform/model-pick/sdk-call"

import type { Agent } from "@/platform/define"

const answer = {
  model: "claude-opus-5-5",
  effort: "medium",
  reason: "It changes several files.",
}

// The router reads only these fields of an agent.
const agent = {
  id: "live-model-pick",
  description: "Works on code",
  model: "opus",
  pool: "plan",
  workspace: { models: ["sonnet"] },
  modelPick: { router: "sonnet" },
} as unknown as Agent

let api: FakeModelApi
let dataDir: string

beforeAll(() => {
  api = startFakeModelApi({ structuredOutput: answer })
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-model-pick-")))
})

afterAll(async () => {
  await api?.stop()
  rmSync(dataDir, { recursive: true, force: true })
})

test("the router gets its answer when the model answers in text first", async () => {
  const call = createSdkRouterCall({
    dataDir,
    credentials: { planToken: "fake-token" },
    sourceEnv: process.env,
    // The env of the router names no API URL, so the test adds the fake.
    query: (params) =>
      query({
        ...params,
        options: {
          ...params.options,
          env: { ...params.options?.env, ANTHROPIC_BASE_URL: api.url },
        },
      }),
  })
  const reply = await call({
    model: "claude-sonnet-5-5",
    pool: "plan",
    prompt: routerPrompt(agent, { text: "Fix the parser.", trigger: "manual" }),
    schema: routerSchema(agent),
    // The time limit of the router: the second ask must fit in it too.
    signal: AbortSignal.timeout(ROUTER_TIMEOUT_MS),
  })
  expect(reply.output).toEqual(answer)
  // The first request got a text reply (its newest text does not ask for
  // the tool), and a later request is the ask of `claude` for the tool.
  const texts = api
    .messages()
    .map((request) => userText(lastUser(request.body)))
  expect(texts.length).toBeGreaterThanOrEqual(2)
  expect(texts[0]).not.toContain("StructuredOutput")
  expect(texts.slice(1).some((text) => text.includes("StructuredOutput"))).toBe(
    true,
  )
}, 90_000)
