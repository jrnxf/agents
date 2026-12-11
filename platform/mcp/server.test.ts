import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { startServer, type HttpServer } from "../http/server"
import { createExecutor, type Executor } from "../runs/executor"
import { createClient, type ServiceClient } from "../runs/service-client"
import { createFakeRunner } from "../runtime/fake-runner"
import { createMcpServer } from "./server"
import { loadConfig } from "@/platform/config"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import askAgent from "@/tests/fixtures/agents/ask-agent"
import echo from "@/tests/fixtures/agents/echo"

import type { Registry } from "../registry"

const agents = [echo, askAgent]
const registry: Registry = {
  list: () => agents,
  agents: () => agents,
  get: (id) => agents.find((agent) => agent.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    // The recording of ask-agent ends at a call that waits for an approval.
    runner: createFakeRunner({
      recordings: (agent) => ({
        start: agent.id === "ask-agent" ? "defer-allow.start" : "echo-read",
      }),
    }),
  })
  server = startServer({
    config: loadConfig({
      DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
      PUBLIC_ORIGIN: "https://agents.example.com",
    }),
    deps: { registry, db, executor },
    staticDir: "/nonexistent",
    port: 0,
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

/** An MCP client connected in memory to a new server. */
async function connect(ownerControls = false): Promise<Client> {
  const mcp = createMcpServer({
    client: createClient(`http://127.0.0.1:${server.port}`),
    ownerControls,
    retryMs: 10,
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await mcp.connect(serverSide)
  const client = new Client({ name: "test", version: "1.0.0" })
  await client.connect(clientSide)
  return client
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args })
  const content = result.content as { type: string; text?: string }[]
  return {
    text: content.map((part) => part.text ?? "").join("\n"),
    isError: result.isError === true,
  }
}

function runIdOf(text: string): string {
  const id = /[0-9a-f]{8}-[0-9a-f-]{27}/.exec(text)?.[0]
  if (id === undefined) throw new Error(`No run id in: ${text}`)
  return id
}

describe("the MCP server", () => {
  // The bug: a list longer than one result was cut in the middle, and the
  // session had no way to read the rest.
  test("a long list comes in parts that join to the whole list", async () => {
    const repositories = Array.from({ length: 900 }, (_, index) => ({
      fullName: `example/repository-${index}`,
      network: "limited",
    }))
    const stub: ServiceClient = {
      get: <T>() => Promise.resolve({ repositories } as T),
      send: () => Promise.reject(new Error("not used")),
      stream: () => Promise.reject(new Error("not used")),
    }
    const mcp = createMcpServer({ client: stub })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await mcp.connect(serverSide)
    const client = new Client({ name: "test", version: "1.0.0" })
    await client.connect(clientSide)

    let joined = ""
    let offset: number | undefined = 0
    while (offset !== undefined) {
      const { text } = await call(client, "repository_list", { offset })
      const cut = text.lastIndexOf("\n... (")
      joined += cut === -1 ? text : text.slice(0, cut)
      const next = /Call again with offset (\d+)/.exec(text.slice(cut))
      offset = cut === -1 || next === null ? undefined : Number(next[1])
    }

    expect(JSON.parse(joined)).toEqual(repositories)
  })

  // The bug: a session starts a run through MCP and gets no answer, or an
  // answer from before the run ended.
  test("a start with wait passes the guards and returns the answer of the agent", async () => {
    const client = await connect()

    const result = await call(client, "run_start", {
      agentId: "echo",
      input: "groceries",
      wait: true,
    })

    expect(result.isError).toBe(false)
    expect(result.text).toContain("Outcome: succeeded.")
    expect(result.text).toContain('> demo.read_note {"name":"groceries"}')
    const shown = await call(client, "run_show", {
      runId: runIdOf(result.text),
    })
    expect(shown.text).toContain("echo #")
    expect(shown.text).toContain("succeeded")
  })

  // The bug: a wait on a run that asks the owner for an approval hangs the
  // tool call, and the session cannot see what the run asks.
  test("a wait returns waiting for a run that asks for an approval, and the approval is listed", async () => {
    const client = await connect()

    const started = await call(client, "run_start", { agentId: "ask-agent" })
    const id = runIdOf(started.text)
    const waited = await call(client, "run_wait", { runId: id })

    expect(waited.isError).toBe(false)
    expect(waited.text).toContain("Outcome: waiting.")
    const listed = await call(client, "approval_list", {})
    const pending = JSON.parse(listed.text) as {
      runId: string
      state: string
    }[]
    expect(pending).toContainEqual(
      expect.objectContaining({ runId: id, state: "pending" }),
    )
    await call(client, "run_cancel", { runId: id })
  })

  // The bug: a control that the service refuses looks like it worked.
  test("a refused control is a tool error with the reason of the service", async () => {
    const client = await connect()
    const started = await call(client, "run_start", {
      agentId: "echo",
      input: "milk",
      wait: true,
    })

    const cancelled = await call(client, "run_cancel", {
      runId: runIdOf(started.text),
    })

    expect(cancelled).toEqual({
      text: "The run already ended as succeeded.",
      isError: true,
    })
  })

  // The bug: a session approves its own risky step, as the owner controls
  // are on with no flag.
  test("the owner controls exist only with the flag", async () => {
    const names = async (ownerControls: boolean) =>
      (await (await connect(ownerControls)).listTools()).tools.map(
        (item) => item.name,
      )
    const without = await names(false)
    const withFlag = await names(true)

    expect(
      withFlag.filter((name) => !without.includes(name)).toSorted(),
    ).toEqual([
      "approval_answer",
      "repository_network_set",
      "run_budget_override",
      "ticket_card_answer",
      "ticket_claim_release",
      "ticket_claim_retry",
      "ticket_list_answer",
    ])
    expect(without).toContain("approval_list")
  })
})
