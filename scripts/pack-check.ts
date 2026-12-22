// Checks the package as an installer gets it. It packs the app with
// `bun pm pack` (which runs prepack: the declarations and the console build),
// installs the tarball into a copy of each example project, and runs the type
// check, the tests and `agents check` of each copy. Then it starts
// `agents dev` from the package installed in the starter and loads the
// console and the fixture agents. A file that the package leaves out, or a
// type that only resolves inside this repository, fails here.
//
// Run it with `bun run pack:check`. It needs the network for `bun install`,
// or a warm Bun cache, and Postgres 17 for `agents dev` (on PATH or in
// PG_BIN).

import { $ } from "bun"
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"

import { FAKE_SOURCE_MARK } from "../web/src/api/fake-source/mark"

const root = resolve(import.meta.dir, "..")

/**
 * The wait for new releases in the bunfig.toml of the repo, in seconds. The
 * example copies live outside the repo, so `bun install` there gets it as a
 * flag: a version published minutes ago can still answer 404 for its tarball.
 */
const bunfig = Bun.TOML.parse(
  await Bun.file(join(root, "bunfig.toml")).text(),
) as { install?: { minimumReleaseAge?: unknown } }
const releaseAge = bunfig.install?.minimumReleaseAge
if (typeof releaseAge !== "number") {
  throw new Error("bunfig.toml sets no install.minimumReleaseAge")
}
const packageName = "@jrnxf/agents"

// Each example project, and the ids that `agents check` prints for it.
const examples = [
  { name: "starter", ids: "hello" },
  { name: "daily-digest", ids: "daily-digest" },
] as const

// Files of the app that a command reads at run time, not through an import.
// The type check and the tests of the starter do not read them.
const runtimeFiles = [
  "web/dist/index.html",
  "sandbox/Containerfile",
  "platform/db/migrations/0001_init.sql",
  "scripts/fake-service.ts",
  "tests/fixtures/agents/echo/agent.ts",
  "tests/fixtures/sdk/echo-read.jsonl",
  "dist/types/platform/define/index.d.ts",
]

function fail(message: string): never {
  throw new Error(`pack check: ${message}`)
}

async function exists(path: string): Promise<boolean> {
  return Bun.file(path).exists()
}

async function step(name: string, run: () => Promise<void>): Promise<void> {
  const started = performance.now()
  await run()
  const seconds = ((performance.now() - started) / 1000).toFixed(1)
  console.log(`ok   ${name} (${seconds} s)`)
}

// Each file under `dir` of the repository, by its path from the root.
async function inventory(dir: string): Promise<string[]> {
  return (
    await readdir(join(root, dir), { recursive: true, withFileTypes: true })
  )
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  const address = server.address()
  await new Promise<void>((done) => server.close(() => done()))
  if (address === null || typeof address === "string") fail("no free port")
  return address.port
}

/**
 * Polls a URL until it answers 200, for up to `ms` milliseconds. Stops at
 * once when the process that should serve it has exited. With
 * `redirect: "manual"`, a redirect is the answer too.
 */
async function waitFor(
  url: string,
  ms: number,
  server: { exitCode: number | null },
  init: { headers?: Record<string, string>; redirect?: "manual" } = {},
): Promise<Response> {
  const end = Date.now() + ms
  for (;;) {
    if (server.exitCode !== null) {
      fail(`the service exited with code ${server.exitCode}`)
    }
    try {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(2_000),
      })
      if (response.ok) return response
      if (init.redirect === "manual" && response.status === 303) {
        return response
      }
    } catch {
      // Not listening yet.
    }
    if (Date.now() > end) fail(`${url} did not answer in ${ms} ms`)
    await Bun.sleep(200)
  }
}

const work = await mkdtemp(join(tmpdir(), "agents-pack-check-"))
try {
  const packDir = join(work, "pack")
  let tarball = ""

  await step("pack", async () => {
    await $`bun pm pack --destination ${packDir} --quiet`.cwd(root).quiet()
    const [name, ...more] = (await readdir(packDir)).filter((file) =>
      file.endsWith(".tgz"),
    )
    if (name === undefined || more.length > 0) {
      fail(`expected one tarball in ${packDir}`)
    }
    tarball = join(packDir, name)
  })

  for (const example of examples) {
    const project = join(work, example.name)

    await step(`${example.name}: copy`, async () => {
      await cp(join(root, "examples", example.name), project, {
        recursive: true,
        filter: (source) => !source.includes("node_modules"),
      })
      const manifestPath = join(project, "package.json")
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"))
      if (manifest.dependencies?.[packageName] === undefined) {
        fail(`${example.name} does not depend on ${packageName}`)
      }
      manifest.dependencies[packageName] = `file:${tarball}`
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
    })

    await step(`${example.name}: install`, async () => {
      await $`bun install --minimum-release-age=${releaseAge}`
        .cwd(project)
        .quiet()
    })

    await step(`${example.name}: typecheck`, async () => {
      await $`bun run typecheck`.cwd(project).quiet()
    })

    await step(`${example.name}: test`, async () => {
      await $`bun run test`.cwd(project).quiet()
    })

    await step(`${example.name}: agents check`, async () => {
      const output = await $`bun run check`.cwd(project).text()
      if (output.trim() !== example.ids) {
        fail(
          `agents check printed ${JSON.stringify(output)}, not "${example.ids}"`,
        )
      }
    })
  }

  const project = join(work, "starter")
  const installed = join(project, "node_modules", packageName)

  await step("files of the package", async () => {
    // Every built console file and every migration, so a later file that
    // the files list of package.json leaves out fails here.
    const required = [
      ...runtimeFiles,
      ...(await inventory("web/dist")),
      ...(await inventory("platform/db/migrations")),
    ]
    for (const file of required) {
      if (!(await exists(join(installed, file)))) {
        fail(`${file} is not in the installed package`)
      }
    }
    // A fixture file is test data too: no screen imports it.
    const testFiles = (await readdir(installed, { recursive: true })).filter(
      (file) =>
        (file.endsWith(".test.ts") || file.endsWith(".fixtures.ts")) &&
        !file.split("/").includes("node_modules"),
    )
    if (testFiles.length > 0) {
      fail(`the package holds test files: ${testFiles.join(", ")}`)
    }
    // zod is a peer dependency: the package and the project must share one
    // copy, or the schemas of the project do not fit the types of defineTool.
    if (await exists(join(installed, "node_modules", "zod", "package.json"))) {
      fail("the package installed its own copy of zod")
    }
  })

  await step("the console leaves out the fake thread source", async () => {
    // The fake source runs in dev and test builds only (thread screens spec
    // 6.3, item 9). Its mark in a built file means a production import.
    for (const file of await inventory("web/dist")) {
      if (
        (await Bun.file(join(root, file)).text()).includes(FAKE_SOURCE_MARK)
      ) {
        fail(`${file} holds the fake thread source`)
      }
    }
  })

  await step("agents dev serves the console", async () => {
    const port = await freePort()
    // The bin of the package, as the host doc runs it, with no `bun run`
    // between, so the stop signal reaches the service.
    const bin = join(project, "node_modules", ".bin", "agents")
    const dev = Bun.spawn(["bun", bin, "dev"], {
      cwd: project,
      env: { ...process.env, LISTEN_PORT: String(port), FAKE_DELAY_MS: "0" },
      stdout: "pipe",
      stderr: "pipe",
    })
    try {
      const origin = `http://127.0.0.1:${port}`
      const page = await (await waitFor(`${origin}/`, 60_000, dev)).text()
      if (!page.includes('<div id="root">')) {
        fail("the console page is not the built index.html")
      }
      // Each /api/ route needs a credential: sign in as the dev browser does.
      const signIn = await waitFor(`${origin}/dev/sign-in`, 5_000, dev, {
        redirect: "manual",
      })
      const cookie = signIn.headers.get("set-cookie")?.split(";")[0]
      if (cookie === undefined) fail("agents dev set no sign-in cookie")
      const agents = await (
        await waitFor(`${origin}/api/agents`, 5_000, dev, {
          headers: { cookie },
        })
      ).text()
      if (!agents.includes('"echo"')) {
        fail("the fixture agents of agents dev did not load")
      }
    } catch (error) {
      // SIGTERM, so the service stops its throwaway database too.
      dev.kill("SIGTERM")
      await dev.exited
      console.error(await new Response(dev.stderr).text())
      throw error
    }
    dev.kill("SIGTERM")
    const code = await dev.exited
    if (code !== 0) {
      console.error(await new Response(dev.stderr).text())
      fail(
        `agents dev did not stop cleanly: exit ${code}, signal ${dev.signalCode}`,
      )
    }
  })
} catch (error) {
  // A failed command of Bun Shell holds its output. Show it.
  if (error instanceof $.ShellError) {
    console.error(error.stdout.toString())
    console.error(error.stderr.toString())
  }
  throw error
} finally {
  await rm(work, { recursive: true, force: true })
}
