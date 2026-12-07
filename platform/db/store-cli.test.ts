import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { resolve } from "node:path"

import { loadRegistry, type Registry } from "../registry"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { listStore } from "./store"
import { runStoreCommand } from "./store-cli"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

let postgres: TestPostgres
let db: Db
let registry: Registry

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  registry = await loadRegistry(
    resolve(import.meta.dir, "../../tests/fixtures/agents"),
  )
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const run = (...args: string[]) => runStoreCommand(args, { db, registry })

describe("the store command", () => {
  test("set stores a list, and get and list show it", async () => {
    const feeds = '["https://example.com/feed.xml"]'

    expect(await run("set", "fixture-agent", "feeds", feeds)).toEqual({
      output: 'Stored "feeds" for fixture-agent.',
      code: 0,
    })
    expect((await listStore(db, "fixture-agent")).map((e) => e.value)).toEqual([
      ["https://example.com/feed.xml"],
    ])
    expect(await run("get", "fixture-agent", "feeds")).toEqual({
      output: '[\n  "https://example.com/feed.xml"\n]',
      code: 0,
    })
    expect(await run("list", "fixture-agent")).toEqual({
      output: `feeds\t${feeds}`,
      code: 0,
    })
  })

  test("a set records the owner as the writer", async () => {
    await run("set", "fixture-agent", "by-owner", "1")
    await run("set", "fixture-agent", "by-owner", "2")
    const entry = (await listStore(db, "fixture-agent")).find(
      (stored) => stored.key === "by-owner",
    )
    expect(entry?.writtenBy).toBe("owner")
    expect(entry?.value).toBe(2)
  })

  test("an unknown agent, a bad JSON value and a missing key fail and store nothing", async () => {
    expect(await run("set", "no-such-agent", "feeds", "[]")).toEqual({
      output: 'No agent has the id "no-such-agent".',
      code: 1,
    })
    expect(await run("set", "fixture-agent", "bad", "[not json")).toEqual({
      output: "The value is not valid JSON.",
      code: 1,
    })
    expect(await run("get", "fixture-agent", "missing")).toEqual({
      output: 'The key "missing" has no value.',
      code: 1,
    })
    expect(
      (await listStore(db, "fixture-agent")).map((entry) => entry.key),
    ).not.toContain("bad")
  })
})
