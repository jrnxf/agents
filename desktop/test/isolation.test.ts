// A bun test process runs many test files. With no isolation, the files share
// one module registry, so the fake `electron` keeps the IPC handlers of the
// file before. A shell test file that skipped electron.reset() then threw
// "A second handler", in a file order that only CI ran. The test script runs
// each file isolated, and this guard fails if it stops. It runs the script
// with one worker, so both fixture files share one process.

import { expect, test } from "bun:test"
import { join } from "node:path"

const root = join(import.meta.dir, "../..")
const fixtures = ["shell-a", "shell-b"].map(
  (name) => `./desktop/test/fixtures/${name}.fixture.ts`,
)

// Bug: a shell test file with no electron.reset() failed CI at random.
test("two shell test files with no reset pass in one run of the test script", async () => {
  const run = Bun.spawn(
    [process.execPath, "run", "test", "--parallel=1", ...fixtures],
    {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const [code, output] = await Promise.all([
    run.exited,
    new Response(run.stderr).text(),
  ])
  expect(output).toContain(" 2 pass")
  expect(code).toBe(0)
}, 20_000)
