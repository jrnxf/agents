import { expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { claudeProjectName, removeClaudeProject } from "./support"

test("the folder name is the cwd with every non-alphanumeric character as a dash", () => {
  expect(
    claudeProjectName(
      "/private/var/folders/mr/w035/T/live-smoke-5G7sqF/work/live-smoke",
    ),
  ).toBe("-private-var-folders-mr-w035-T-live-smoke-5G7sqF-work-live-smoke")
  expect(claudeProjectName("/a b/c.d_e")).toBe("-a-b-c-d-e")
})

// The live tests make their data dir with mkdtemp in the real temp dir: /tmp
// on Linux, a folder named T on macOS. The fixture uses that same parent.
function fixture() {
  const projects = realpathSync(mkdtempSync(join(tmpdir(), "support-test-")))
  const dataDir = join(realpathSync(tmpdir()), "live-smoke-5G7sqF")
  return { projects, dataDir }
}

test("it removes only the folder of the live work dir", () => {
  const { projects, dataDir } = fixture()
  const own = join(
    projects,
    claudeProjectName(join(dataDir, "work", "live-smoke")),
  )
  const other = join(
    projects,
    claudeProjectName(
      join(realpathSync(tmpdir()), "live-smoke-zzzzzz", "work", "live-smoke"),
    ),
  )
  mkdirSync(own)
  mkdirSync(other)
  removeClaudeProject(dataDir, "live-smoke", projects)
  expect(existsSync(own)).toBe(false)
  expect(existsSync(other)).toBe(true)
  rmSync(projects, { recursive: true, force: true })
})

test("it does nothing when the folder is absent", () => {
  const { projects, dataDir } = fixture()
  const other = join(projects, "-Users-someone-code-agents")
  mkdirSync(other)
  expect(() =>
    removeClaudeProject(dataDir, "live-smoke", projects),
  ).not.toThrow()
  // The folder of another project stays, and nothing is created.
  expect(readdirSync(projects)).toEqual(["-Users-someone-code-agents"])
  rmSync(projects, { recursive: true, force: true })
})

test("it refuses a work dir that is not a live temp dir", () => {
  const { projects } = fixture()
  const real = join(projects, "-Users-someone-code-agents")
  mkdirSync(real)
  expect(() =>
    removeClaudeProject("/home/user/code", "agents", projects),
  ).toThrow()
  expect(() =>
    removeClaudeProject(
      "/home/user/code/live-smoke-5G7sqF",
      "live-smoke",
      projects,
    ),
  ).toThrow()
  expect(() =>
    removeClaudeProject(
      join(realpathSync(tmpdir()), "live-smoke"),
      "live-smoke",
      projects,
    ),
  ).toThrow()
  expect(() =>
    removeClaudeProject(
      join(realpathSync(tmpdir()), "nested", "live-smoke-5G7sqF"),
      "live-smoke",
      projects,
    ),
  ).toThrow()
  expect(() =>
    removeClaudeProject(
      join(realpathSync(tmpdir()), "live-smoke-5G7sqF"),
      "../../../Users/someone/code/agents",
      projects,
    ),
  ).toThrow()
  expect(existsSync(real)).toBe(true)
  rmSync(projects, { recursive: true, force: true })
})
