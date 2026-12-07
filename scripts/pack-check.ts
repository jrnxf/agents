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
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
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
  "tests/fixtures/agents/echo.ts",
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

/**
 * Reads the output of `agents dev` until it names the url that it serves, for
 * up to `ms` milliseconds. The service binds port 0, so only it knows its port.
 */
async function servedUrl(
  stdout: ReadableStream<Uint8Array>,
  ms: number,
): Promise<string> {
  const reader = stdout.getReader()
  const decoder = new TextDecoder()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    void reader.cancel()
  }, ms)
  let text = ""
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done && timedOut)
        fail(`agents dev named no url in ${ms} ms:\n${text}`)
      if (done) fail(`agents dev exited before it named a url:\n${text}`)
      text += decoder.decode(value, { stream: true })
      // A whole line: a read can end inside the url.
      const url = /^Service at (\S+)\r?\n/m.exec(text)?.[1]
      if (url === undefined) continue
      // The rest of the output goes nowhere, so a full pipe never blocks
      // the service.
      void (async () => {
        for (;;) {
          const next = await reader.read().catch(() => null)
          if (next === null || next.done) return
        }
      })()
      return url
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Polls a URL until it answers 200, for up to `ms` milliseconds. Stops at
 * once when the process that should serve it has exited.
 */
async function waitFor(
  url: string,
  ms: number,
  server: { exitCode: number | null },
): Promise<Response> {
  const end = Date.now() + ms
  for (;;) {
    if (server.exitCode !== null) {
      fail(`the service exited with code ${server.exitCode}`)
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) })
      if (response.ok) return response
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
      await $`bun install`.cwd(project).quiet()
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
    const testFiles = (await readdir(installed, { recursive: true })).filter(
      (file) =>
        file.endsWith(".test.ts") && !file.split("/").includes("node_modules"),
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

  await step("agents dev serves the console", async () => {
    // The bin of the package, as the host doc runs it, with no `bun run`
    // between, so the stop signal reaches the service.
    const bin = join(project, "node_modules", ".bin", "agents")
    const dev = Bun.spawn(["bun", bin, "dev"], {
      cwd: project,
      env: { ...process.env, LISTEN_PORT: "0", FAKE_DELAY_MS: "0" },
      stdout: "pipe",
      stderr: "pipe",
    })
    try {
      // A port that a probe found and closed can go to another process before
      // the service binds it, so the service picks its own.
      const origin = await servedUrl(dev.stdout, 60_000)
      const page = await (await waitFor(`${origin}/`, 5_000, dev)).text()
      if (!page.includes('<div id="root">')) {
        fail("the console page is not the built index.html")
      }
      const agents = await (
        await waitFor(`${origin}/api/agents`, 5_000, dev)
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
