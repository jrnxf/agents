import { $ } from "bun"
// The wall around chat/: if the rule stops reporting, a chat file can import
// agents code, and each app that imports a chat door breaks on it. The test
// runs oxlint with the config of the repository on files in a temp chat/.
import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "../..")

const inside = `import { a } from "./turns"
import type { B } from "../protocol"
export * from "../protocol/events"
import { c } from "@jrnxf/agents/chat/protocol"
import * as React from "react"
import { join } from "node:path"
`

const fromOutside = `import { a } from "@jrnxf/agents/chat/client"
import type { B } from "@jrnxf/agents/chat/protocol"
import { c } from "../../platform/db/runs"
import { d } from "@/api/keys"
`

const intoChat = [
  `import { a } from "../../chat/client/run-stream"`,
  `import type { B } from "../../chat/protocol"`,
  `export * from "../../chat/client"`,
  `import { c } from "@/chat/client/turns"`,
]

const outside = [
  `import { a } from "../../platform/db/runs"`,
  `import type { B } from "@platform/http/api-types"`,
  `import { c } from "@/api/keys"`,
  `import { d } from "@jrnxf/agents/define"`,
  `export { e } from "../../web/src/api/view"`,
  `const f = import("../../platform/config")`,
]

test("chat-wall reports each import across the wall of chat/, and no other", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chat-wall-"))
  try {
    const config = JSON.parse(
      await readFile(join(root, ".oxlintrc.json"), "utf8"),
    ) as { jsPlugins: string[] }
    config.jsPlugins = config.jsPlugins.map((plugin) =>
      plugin.startsWith(".")
        ? join(root, plugin)
        : Bun.resolveSync(plugin, root),
    )
    await writeFile(join(dir, ".oxlintrc.json"), JSON.stringify(config))
    await mkdir(join(dir, "chat/client"), { recursive: true })
    await writeFile(join(dir, "chat/client/inside.ts"), inside)
    await writeFile(join(dir, "chat/client/outside.ts"), outside.join("\n"))
    // A web file: `@/` is web/src there. A platform file: `@/` is the root.
    await mkdir(join(dir, "web/src/api"), { recursive: true })
    await writeFile(join(dir, "web/src/api/door.ts"), fromOutside)
    await mkdir(join(dir, "platform/runs"), { recursive: true })
    await writeFile(join(dir, "platform/runs/into.ts"), intoChat.join("\n"))
    const bin = join(root, "node_modules/.bin/oxlint")
    const out =
      await $`${bin} -c .oxlintrc.json --format json chat web platform`
        .cwd(dir)
        .nothrow()
        .text()
    const found = (
      JSON.parse(out) as {
        diagnostics: {
          code: string
          filename: string
          labels: { span: { line: number } }[]
        }[]
      }
    ).diagnostics
      .filter((d) => d.code === "agents(chat-wall)")
      .map((d) => `${d.filename}:${d.labels[0]?.span.line}`)
    expect(found.toSorted()).toEqual([
      ...outside.map((_, i) => `chat/client/outside.ts:${i + 1}`),
      ...intoChat.map((_, i) => `platform/runs/into.ts:${i + 1}`),
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
