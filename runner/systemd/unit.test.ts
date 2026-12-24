// The systemd user unit of the runner (runner spec 5.18), with a fake
// systemctl and a fake socket, in a temporary home folder.
import { afterAll, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeUserUnit, UNIT_NAME } from "./unit"

const roots: string[] = []
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function setup(home: string) {
  const bundled = join(home, "download", "agents-runner")
  mkdirSync(join(home, "download"), { recursive: true })
  writeFileSync(bundled, "#!/bin/sh\n")
  const calls: string[] = []
  const unit = makeUserUnit({
    bundled,
    home,
    env: {},
    systemctl: async (args) => {
      calls.push(args.join(" "))
      return 0
    },
    read: async () => "no\n",
    link: {
      info: async () => true,
      threads: async () => [],
      follow: async () => null,
    },
  })
  return { unit, calls }
}

function tempHome(name: string): string {
  const root = mkdtempSync(join(tmpdir(), "runner-unit-"))
  roots.push(root)
  // The unit names the real path: on macOS, the temp folder is behind a link.
  const home = join(realpathSync(root), name)
  mkdirSync(home)
  return home
}

test("a home folder with a space or a % starts the runner, with no value from the Mac", async () => {
  // Bug: a path with a space splits ExecStart in two words, a % reads as a
  // specifier, and the runner never starts; or an Environment= line puts a
  // value of the Mac in the remote.
  const home = tempHome("the owner %h $HOME")
  const { unit } = setup(home)

  expect(await unit.install()).toBe("up")

  const text = readFileSync(unit.unitPath, "utf8")
  const rest = ".local/share/agents/runner/bin/agents-runner"
  expect(text).toContain(
    `ExecStart="${join(home, "..")}/the owner %%h $$HOME/${rest}"\n`,
  )
  expect(text).not.toMatch(/^Environment/m)
})

test("a second install leaves one unit and restarts the runner on the new binary", async () => {
  // Bug: a second add of the same host starts a second runner on the same
  // data folder, or leaves the old binary running.
  const home = tempHome("user")
  const { unit, calls } = setup(home)

  await unit.install()
  await unit.install()

  expect(readdirSync(join(unit.unitPath, ".."))).toEqual([UNIT_NAME])
  expect(calls).toEqual([
    "daemon-reload",
    `enable ${UNIT_NAME}`,
    `restart ${UNIT_NAME}`,
    "daemon-reload",
    `enable ${UNIT_NAME}`,
    `restart ${UNIT_NAME}`,
  ])
})
