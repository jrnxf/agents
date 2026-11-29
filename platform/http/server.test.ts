import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadConfig } from "@/platform/config"
import { loadRegistry, type Registry } from "@/platform/registry"

import { createDb, type Db } from "../db/pool"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"

import type {
  AgentSourceResponse,
  ApiAgent,
  ApiError,
  ApiPlaceholder,
} from "./api-types"
import { json } from "./router"
import { startServer, type HttpServer } from "./server"

const origin = "https://agents.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
  PUBLIC_ORIGIN: origin,
})

let root: string
let staticDir: string
let server: HttpServer
let registry: Registry
let db: Db
let executor: Executor
let base: string

const hostHeader = { host: "agents.example.com" }
const post = {
  method: "POST",
  headers: { origin, "content-type": "application/json" },
}

async function errorOf(response: Response): Promise<ApiError> {
  return (await response.json()) as ApiError
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "http-test-"))
  staticDir = join(root, "dist")
  await mkdir(join(staticDir, "assets"), { recursive: true })
  await writeFile(join(staticDir, "index.html"), "<!doctype html><p>app</p>")
  await writeFile(join(staticDir, "assets", "app-abc.js"), "console.log(1)")
  await writeFile(join(root, "secret.txt"), "secret")
  registry = await loadRegistry(
    join(import.meta.dir, "../../tests/fixtures/agents")
  )
  // The pool connects on its first query, and these tests run none.
  db = createDb(config.databaseUrl)
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  server = startServer({
    config,
    deps: { registry, db, executor },
    staticDir,
    port: 0,
    routes: [
      {
        method: "POST",
        path: "/api/dummy/:id",
        handler: async ({ request, params }) =>
          json({ id: params.id, body: await request.json() }),
      },
      {
        method: "POST",
        path: "/api/empty",
        handler: () => json({ ok: true }),
      },
      {
        method: "POST",
        path: "/api/exempt-dummy",
        exemptOrigin: true,
        handler: () => json({ signed: true }),
      },
      {
        method: "GET",
        path: "/api/stream",
        handler: () => new Response("data: hi\n\n"),
      },
      {
        method: "GET",
        path: "/api/boom",
        handler: () => {
          throw new Error("secret detail")
        },
      },
    ],
  })
  base = `http://127.0.0.1:${server.port}`
})

afterAll(async () => {
  await server.stop()
  await db.close()
  await rm(root, { recursive: true, force: true })
})

describe("agent routes", () => {
  test("GET /api/agents lists real agents then placeholders with a kind", async () => {
    const response = await fetch(`${base}/api/agents`)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("application/json")
    const body = (await response.json()) as {
      agents: (ApiAgent | ApiPlaceholder)[]
    }
    // Other fixture agents may join the folder, so check the known ones in
    // their order.
    const known = [
      "echo",
      "fixture-agent",
      "fixture-early",
      "fixture-placeholder",
    ]
    expect(
      body.agents.filter((a) => known.includes(a.id)).map((a) => [a.id, a.kind])
    ).toEqual([
      ["echo", "agent"],
      ["fixture-agent", "agent"],
      ["fixture-early", "placeholder"],
      ["fixture-placeholder", "placeholder"],
    ])
  })

  test("GET /api/agents/:id returns the definition fields of an agent", async () => {
    const response = await fetch(`${base}/api/agents/fixture-agent`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      kind: "agent",
      id: "fixture-agent",
      description: "A valid agent for the registry tests.",
      file: "agents/fixture-agent.ts",
      model: "haiku",
      pool: "api",
      budget: { usdPerMonth: 1, atBudget: "queue" },
      limits: { maxTurns: 5 },
      triggers: [{ kind: "manual", input: null }],
      policy: { "fixture.echo": "auto" },
      tools: [
        {
          name: "fixture.echo",
          description: "Return the text.",
          effect: "read",
        },
      ],
    })
  })

  test("a placeholder shows its place in the build order", async () => {
    const response = await fetch(`${base}/api/agents/fixture-early`)
    expect(await response.json()).toEqual({
      kind: "placeholder",
      id: "fixture-early",
      description: "A placeholder that sorts first.",
      file: "agents/fixture-placeholder-early.ts",
      order: 1,
    })
  })

  test("GET /api/agents/:id/source returns the loaded file", async () => {
    const response = await fetch(`${base}/api/agents/fixture-agent/source`)
    expect(response.status).toBe(200)
    const body = (await response.json()) as AgentSourceResponse
    expect(body.path).toBe("agents/fixture-agent.ts")
    expect(body.language).toBe("typescript")
    expect(body.text).toBe(
      await Bun.file(
        join(import.meta.dir, "../../tests/fixtures/agents/fixture-agent.ts")
      ).text()
    )
  })

  test("the source of an unknown id gives a JSON 404", async () => {
    const response = await fetch(`${base}/api/agents/nope/source`)
    expect(response.status).toBe(404)
    expect(await errorOf(response)).toEqual({
      error: { code: "not_found", message: 'No agent with id "nope".' },
    })
  })

  test("a path in the id cannot reach another file", async () => {
    for (const id of [
      "..%2Fpackage.json",
      "..%2F..%2Fpackage.json",
      "%2E%2E",
    ]) {
      const response = await fetch(`${base}/api/agents/${id}/source`)
      expect(response.status).toBe(404)
    }
  })

  test("an unknown id gives a JSON 404", async () => {
    const response = await fetch(`${base}/api/agents/nope`)
    expect(response.status).toBe(404)
    expect(await errorOf(response)).toEqual({
      error: { code: "not_found", message: 'No agent with id "nope".' },
    })
  })
})

describe("routing", () => {
  test("an unknown /api path gives a JSON 404, not index.html", async () => {
    const response = await fetch(`${base}/api/nothing/here`)
    expect(response.status).toBe(404)
    expect(response.headers.get("content-type")).toContain("application/json")
    expect((await errorOf(response)).error.code).toBe("not_found")
  })

  test("a known path with the wrong method gives 405 and Allow", async () => {
    const response = await fetch(`${base}/api/agents`, post)
    expect(response.status).toBe(405)
    expect(response.headers.get("allow")).toBe("GET")
    expect((await errorOf(response)).error.code).toBe("method_not_allowed")
  })

  test("path params reach the handler, decoded", async () => {
    const response = await fetch(`${base}/api/dummy/a%20b`, {
      ...post,
      body: JSON.stringify({ n: 1 }),
    })
    expect(await response.json()).toEqual({ id: "a b", body: { n: 1 } })
  })

  test("a handler that throws gives a generic JSON 500", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {})
    const response = await fetch(`${base}/api/boom`)
    log.mockRestore()
    expect(response.status).toBe(500)
    const body = await errorOf(response)
    expect(body.error.code).toBe("internal")
    expect(JSON.stringify(body)).not.toContain("secret detail")
  })
})

describe("guards", () => {
  test("a Host that is not the public origin or a local address gets 403", async () => {
    const response = await fetch(`${base}/api/agents`, {
      headers: { host: "evil.example.net" },
    })
    expect(response.status).toBe(403)
    expect((await errorOf(response)).error.code).toBe("forbidden")
  })

  test("the Host check also covers the UI files", async () => {
    const response = await fetch(`${base}/`, {
      headers: { host: "evil.example.net" },
    })
    expect(response.status).toBe(403)
  })

  test("the host of the public origin passes", async () => {
    const response = await fetch(`${base}/api/agents`, {
      headers: hostHeader,
    })
    expect(response.status).toBe(200)
  })

  test("the listen address with the bound port passes, another port does not", async () => {
    const good = await fetch(`${base}/api/agents`, {
      headers: { host: `localhost:${server.port}` },
    })
    expect(good.status).toBe(200)
    const bad = await fetch(`${base}/api/agents`, {
      headers: { host: `localhost:${server.port + 1}` },
    })
    expect(bad.status).toBe(403)
  })

  test("a state change without Origin gets 403", async () => {
    const response = await fetch(`${base}/api/dummy/1`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
    expect(response.status).toBe(403)
  })

  test("a state change from another Origin gets 403", async () => {
    for (const bad of ["https://evil.example.net", "null", `${origin}.evil`]) {
      const response = await fetch(`${base}/api/dummy/1`, {
        method: "POST",
        headers: { origin: bad, "content-type": "application/json" },
        body: "{}",
      })
      expect(response.status).toBe(403)
    }
  })

  test("every state-changing method is checked", async () => {
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const response = await fetch(`${base}/api/dummy/1`, {
        method,
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      // 403 and not 405: the guard runs before the method is matched.
      expect(response.status).toBe(403)
    }
  })

  test("a state change whose body is not JSON gets 415", async () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded"]) {
      const response = await fetch(`${base}/api/dummy/1`, {
        method: "POST",
        headers: { origin, "content-type": type },
        body: "a=1",
      })
      expect(response.status).toBe(415)
      expect((await errorOf(response)).error.code).toBe(
        "unsupported_media_type"
      )
    }
  })

  test("JSON with a charset passes", async () => {
    const response = await fetch(`${base}/api/dummy/1`, {
      method: "POST",
      headers: { origin, "content-type": "application/json; charset=utf-8" },
      body: "{}",
    })
    expect(response.status).toBe(200)
  })

  test("a state change with no body needs no content type", async () => {
    const response = await fetch(`${base}/api/empty`, {
      method: "POST",
      headers: { origin },
    })
    expect(response.status).toBe(200)
  })

  test("the public origin passes on a state change, even with the local host", async () => {
    const response = await fetch(`${base}/api/dummy/1`, {
      ...post,
      body: "{}",
    })
    expect(response.status).toBe(200)
  })

  test("a GET needs no Origin", async () => {
    const response = await fetch(`${base}/api/stream`)
    expect(response.status).toBe(200)
  })

  test("a route marked exemptOrigin needs no Origin but keeps the Host check", async () => {
    const ok = await fetch(`${base}/api/exempt-dummy`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })
    expect(ok.status).toBe(200)
    const wrongHost = await fetch(`${base}/api/exempt-dummy`, {
      method: "POST",
      headers: { host: "evil.example.net", "content-type": "application/json" },
      body: "{}",
    })
    expect(wrongHost.status).toBe(403)
  })
})

describe("UI files", () => {
  test("/ serves index.html", async () => {
    const response = await fetch(`${base}/`)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/html")
    expect(await response.text()).toContain("<p>app</p>")
  })

  test("a UI route falls back to index.html", async () => {
    const response = await fetch(`${base}/agents/fixture-agent/runs`)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain("<p>app</p>")
  })

  test("an existing asset is served with a long cache", async () => {
    const response = await fetch(`${base}/assets/app-abc.js`)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe("console.log(1)")
    expect(response.headers.get("cache-control")).toContain("immutable")
  })

  test("index.html is not cached", async () => {
    const response = await fetch(`${base}/`)
    expect(response.headers.get("cache-control")).toBe("no-cache")
  })

  test("a missing file with an extension gets 404, not index.html", async () => {
    for (const path of ["/assets/missing.js", "/favicon.ico", "/x/y.css"]) {
      const response = await fetch(`${base}${path}`)
      expect(response.status).toBe(404)
      expect(await response.text()).not.toContain("<p>app</p>")
    }
  })

  test("a path that leaves the folder gets 404", async () => {
    const response = await fetch(`${base}/..%2fsecret.txt`)
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain("secret")
  })

  test("a state change on a UI path is not served as a page", async () => {
    const response = await fetch(`${base}/agents`, {
      ...post,
      body: "{}",
    })
    expect(response.status).toBe(404)
  })

  test("without a built UI, a page request gets a JSON 404", async () => {
    const empty = startServer({
      config,
      deps: { registry, db, executor },
      staticDir: join(root, "no-such-dist"),
      port: 0,
    })
    try {
      const response = await fetch(`http://127.0.0.1:${empty.port}/`)
      expect(response.status).toBe(404)
      expect((await errorOf(response)).error.code).toBe("not_found")
    } finally {
      await empty.stop()
    }
  })
})

describe("security headers", () => {
  test("API, page and asset responses carry them", async () => {
    for (const path of ["/api/agents", "/", "/assets/app-abc.js", "/nope.js"]) {
      const response = await fetch(`${base}${path}`)
      expect(response.headers.get("x-content-type-options")).toBe("nosniff")
      expect(response.headers.get("referrer-policy")).toBe("no-referrer")
      expect(response.headers.get("x-frame-options")).toBe("DENY")
      const csp = response.headers.get("content-security-policy") ?? ""
      expect(csp).toContain("default-src 'self'")
      expect(csp).toContain("frame-ancestors 'none'")
      expect(csp).toContain("object-src 'none'")
    }
  })

  test("an API response is not cached", async () => {
    const response = await fetch(`${base}/api/agents`)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  test("a guard rejection carries them too", async () => {
    const response = await fetch(`${base}/api/agents`, {
      headers: { host: "evil.example.net" },
    })
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
  })
})
