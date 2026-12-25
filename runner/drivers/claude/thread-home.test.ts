// The remove of the own folder of a thread (runner issue 29, case 2). The
// runner removes it outside the sandbox of the agent, so it takes a link
// away as the entry alone.
import { expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeThreadHome, removeThreadHome } from "./thread-home"

const thread = "0b7f3c1e-5d2a-4c8b-9e6f-1a2b3c4d5e6f"

test("the remove takes links away as entries and keeps each entry outside the folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "thread-home-"))
  try {
    const data = join(root, "app", "data")
    mkdirSync(data, { recursive: true })
    const other = join(root, "other")
    mkdirSync(join(other, "kept"), { recursive: true })
    symlinkSync(other, join(makeThreadHome(data, thread), "entry"))
    await removeThreadHome(data, thread)
    expect(existsSync(join(root, "app", "homes", thread))).toBe(false)
    symlinkSync(other, join(root, "app", "homes", thread))
    await removeThreadHome(data, thread)
    expect(existsSync(join(root, "app", "homes", thread))).toBe(false)
    expect(existsSync(join(other, "kept"))).toBe(true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
