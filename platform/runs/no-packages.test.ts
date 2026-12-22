// A machine that is not the service host (the owner's laptop, a coding
// session elsewhere) installs the agents command as a copy of the source with
// no node_modules, and names the service with AGENTS_URL. The bugs this
// guards: an npm import in the path of a client command (`agents runs`,
// `agents reminders`, `agents tickets`) makes that install fail with "Cannot find package", or
// the command ignores AGENTS_URL and calls loopback, or it sends a token that
// the route refuses (sign-in spec 5.13). A host command there
// must say that it needs the service's own install, not crash on a package.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "../..")
let copy: string

beforeAll(() => {
  copy = mkdtempSync(join(tmpdir(), "agents-runs-copy-"))
  // The same files as the package that installs the command.
  for (const name of ["package.json", "tsconfig.json", "platform", "chat"]) {
    cpSync(join(root, name), join(copy, name), { recursive: true })
  }
})

afterAll(() => {
  rmSync(copy, { recursive: true, force: true })
})

// Made-up tokens, in the shape that the config takes.
const runsToken = "0123456789abcdef".repeat(4)
const ticketsToken = "fedcba9876543210".repeat(4)

async function run(args: string[], url: string) {
  const child = Bun.spawn(["bun", "--no-install", "platform/cli.ts", ...args], {
    cwd: copy,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      AGENTS_URL: url,
      RUNS_API_TOKEN: runsToken,
      TICKETS_API_TOKEN: ticketsToken,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [code, stderr] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
  ])
  return { args, code, stderr }
}

test("the client commands work from a copy with no node_modules, at AGENTS_URL", async () => {
  const paths: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const bearer = request.headers.get("authorization")
      paths.push(`${new URL(request.url).pathname} ${bearer}`)
      return Response.json(
        { error: { code: "teapot", message: "The test service answered." } },
        { status: 418 },
      )
    },
  })
  const url = `http://127.0.0.1:${server.port}`
  try {
    for (const args of [
      ["runs", "list"],
      ["reminders", "list"],
      ["tickets", "list"],
    ]) {
      expect(await run(args, url)).toEqual({
        args,
        code: 1,
        stderr: expect.stringContaining("The test service answered."),
      })
    }
    // The ticket list route takes only the ticket token, and refuses the
    // runs token (platform/http/guards.ts).
    expect(paths).toEqual([
      `/api/runs Bearer ${runsToken}`,
      `/api/credentials Bearer ${runsToken}`,
      `/api/reminders Bearer ${runsToken}`,
      `/api/ticket-lists Bearer ${ticketsToken}`,
    ])

    expect(await run(["migrate"], url)).toEqual({
      args: ["migrate"],
      code: 1,
      stderr: expect.stringContaining("needs the npm packages"),
    })
  } finally {
    await server.stop(true)
  }
})
