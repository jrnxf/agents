// A machine that is not the service host (the owner's laptop, a coding
// session elsewhere) installs the agents command as a copy of the source with
// no node_modules, and names the service with AGENTS_URL. The bug this guards:
// an npm import in the path of `agents runs` makes that install fail with
// "Cannot find package", or the command ignores AGENTS_URL and calls loopback.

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

test("agents runs works from a copy with no node_modules, at AGENTS_URL", async () => {
  const paths: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      paths.push(new URL(request.url).pathname)
      return Response.json(
        { error: { code: "teapot", message: "The test service answered." } },
        { status: 418 },
      )
    },
  })
  try {
    const child = Bun.spawn(
      ["bun", "--no-install", "platform/cli.ts", "runs", "list"],
      {
        cwd: copy,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          AGENTS_URL: `http://127.0.0.1:${server.port}`,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [code, stderr] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ])
    expect(stderr).toContain("The test service answered.")
    expect(code).toBe(1)
    expect(paths.length).toBeGreaterThan(0)
  } finally {
    await server.stop(true)
  }
})
