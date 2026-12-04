// The ticket list routes with Postgres and a fake GitHub (ticket loop spec
// 5.1, 8). The bugs: a list goes from propose to approved with no answer of
// the owner, or with a version the owner did not see (criteria 69, 72), and a
// repository ends up with two open lists, so the tickets of a replaced list
// still run.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { loadConfig } from "@/platform/config"
import type { Agent } from "@/platform/define"
import type { Registry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { tickets } from "../define/triggers"
import type { Notification } from "../notify/channel"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import type { IssueRead, TicketReader } from "../tickets/github"
import type {
  ApiError,
  ApiTicketList,
  ProposeTicketListResponse,
  TicketListsResponse,
} from "./api-types"
import { startServer, type HttpServer } from "./server"

const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
  PUBLIC_ORIGIN: "https://agents.example.com",
})

const agent = {
  id: "coder",
  triggers: [tickets({ repositories: ["acme/shop"] })],
} as unknown as Agent

const registry: Registry = {
  list: () => [],
  agents: () => [agent],
  get: () => undefined,
  getAgent: () => undefined,
  source: () => undefined,
}

// Every issue is open and free. The spec issue is #1. These routes read no
// pull request.
const reader: TicketReader = {
  async readTick(repository, numbers) {
    return {
      issues: await reader.readIssues(repository, numbers),
      pullRequests: new Map(),
    }
  },
  async openPullRequests() {
    return []
  },
  async readIssues(_repository, numbers) {
    return new Map(
      numbers.map((number): [number, IssueRead] => [
        number,
        {
          number,
          nodeId: `I_${number}`,
          state: "OPEN",
          stateReason: null,
          title: `Ticket ${number}`,
          body: "Do the thing.",
          labels: [],
          readyLabeledBy: null,
          blockedBy: [],
          hiddenBlockers: 0,
          subIssues: 0,
        },
      ])
    )
  },
}

const pushes: Notification[] = []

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
    liveRunLimit: 1,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
  server = startServer({
    config,
    deps: {
      registry,
      db,
      executor,
      ticketReader: reader,
      channel: {
        name: "fake",
        send: async (notification) => {
          pushes.push(notification)
        },
      },
    },
    staticDir: "/nonexistent",
    port: 0,
    hostname: "127.0.0.1",
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

function call(method: string, path: string, body?: unknown) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: {
      origin: `http://127.0.0.1:${server.port}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function propose(issues: number[]): Promise<ApiTicketList> {
  const response = await call("POST", "/api/ticket-lists", {
    repository: "acme/shop",
    specIssue: 1,
    issues,
  })
  expect(response.status).toBe(201)
  return ((await response.json()) as ProposeTicketListResponse).list
}

function answer(list: { id: string }, body: unknown) {
  return call("POST", `/api/ticket-lists/${list.id}/answer`, body)
}

async function stateOf(id: string): Promise<string | undefined> {
  const response = await call("GET", "/api/ticket-lists")
  const { lists } = (await response.json()) as TicketListsResponse
  return lists.find((list) => list.id === id)?.state
}

test("a proposed list waits for the owner, and a newer approval closes the open list", async () => {
  const first = await propose([2, 3])
  expect(first.state).toBe("pending")
  expect(pushes.at(-1)?.title).toBe("Approve 2 tickets for acme/shop?")
  const pending = await call("GET", "/api/ticket-lists?state=pending")
  expect(
    ((await pending.json()) as TicketListsResponse).lists.map((l) => l.id)
  ).toEqual([first.id])

  const approved = await answer(first, {
    answer: "approve",
    version: first.version,
  })
  expect(approved.status).toBe(200)
  expect(await stateOf(first.id)).toBe("approved")

  const second = await propose([3, 4])
  expect(await stateOf(first.id)).toBe("approved")
  const again = await answer(second, {
    answer: "approve",
    version: second.version,
    note: "4 is new.",
  })
  expect(again.status).toBe(200)
  expect(await stateOf(second.id)).toBe("approved")
  expect(await stateOf(first.id)).toBe("closed")
})

test("an answer with an old version, or to a list that has an answer, gets 409 and changes nothing", async () => {
  const replaced = await propose([5])
  const list = await propose([5, 6])
  // The newer list replaced the older pending one.
  expect(await stateOf(replaced.id)).toBe("closed")
  const late = await answer(replaced, {
    answer: "approve",
    version: replaced.version,
  })
  expect(late.status).toBe(409)
  expect(((await late.json()) as ApiError).error.code).toBe("conflict")

  const stale = await answer(list, {
    answer: "approve",
    version: list.version + 1,
  })
  expect(stale.status).toBe(409)
  expect(await stateOf(list.id)).toBe("pending")

  const denied = await answer(list, { answer: "deny", version: list.version })
  expect(denied.status).toBe(200)
  const twice = await answer(list, {
    answer: "approve",
    version: list.version,
  })
  expect(twice.status).toBe(409)
  expect(await stateOf(list.id)).toBe("denied")
})
