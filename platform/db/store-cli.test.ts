import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { resolve } from "node:path"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/tests/support/postgres"

import { loadRegistry, type Registry } from "../registry"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { listStore } from "./store"
import { runStoreCommand, storeUsage } from "./store-cli"

let postgres: TestPostgres
let db: Db
let registry: Registry

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  registry = await loadRegistry(resolve(import.meta.dir, "../../agents"))
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

const run = (...args: string[]) => runStoreCommand(args, { db, registry })

describe("the store command", () => {
  test("set stores the feed list of the digest, and get and list show it", async () => {
    const feeds = '["https://example.com/feed.xml"]'

    expect(await run("set", "daily-digest", "feeds", feeds)).toEqual({
      output: 'Stored "feeds" for daily-digest.',
      code: 0,
    })
    expect((await listStore(db, "daily-digest")).map((e) => e.value)).toEqual([
      ["https://example.com/feed.xml"],
    ])
    expect(await run("get", "daily-digest", "feeds")).toEqual({
      output: '[\n  "https://example.com/feed.xml"\n]',
      code: 0,
    })
    expect(await run("list", "daily-digest")).toEqual({
      output: `feeds\t${feeds}`,
      code: 0,
    })
  })

  test("a set records the owner as the writer", async () => {
    await run("set", "daily-digest", "by-owner", "1")
    const entry = (await listStore(db, "daily-digest")).find(
      (stored) => stored.key === "by-owner"
    )
    expect(entry?.writtenBy).toBe("owner")
  })

  test("a second set replaces the value", async () => {
    await run("set", "daily-digest", "note", '"first"')
    await run("set", "daily-digest", "note", '"second"')
    expect((await run("get", "daily-digest", "note")).output).toBe('"second"')
  })

  test("an unknown agent, a bad JSON value and a missing key fail and store nothing", async () => {
    expect(await run("set", "no-such-agent", "feeds", "[]")).toEqual({
      output: 'No agent has the id "no-such-agent".',
      code: 1,
    })
    expect(await run("set", "daily-digest", "bad", "[not json")).toEqual({
      output: "The value is not valid JSON.",
      code: 1,
    })
    expect(await run("get", "daily-digest", "missing")).toEqual({
      output: 'The key "missing" has no value.',
      code: 1,
    })
    expect(
      (await listStore(db, "daily-digest")).map((entry) => entry.key)
    ).not.toContain("bad")
  })

  test("a value over the size limit fails", async () => {
    const big = JSON.stringify("x".repeat(64 * 1024))
    expect((await run("set", "daily-digest", "big", big)).code).toBe(1)
  })

  test("a wrong command shows the usage", async () => {
    expect(await run()).toEqual({ output: storeUsage, code: 1 })
    expect(await run("drop", "daily-digest", "feeds")).toEqual({
      output: storeUsage,
      code: 1,
    })
    expect(await run("set", "daily-digest", "feeds")).toEqual({
      output: storeUsage,
      code: 1,
    })
  })

  test("list of an empty store says so", async () => {
    expect(await run("list", "long-research")).toEqual({
      output: "The store is empty.",
      code: 0,
    })
  })
})
