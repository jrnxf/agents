import { $ } from "bun"
// The wall around chat/: if the rule stops reporting, a chat file can import
// agents code, and each app that imports a chat door breaks on it. The same
// rule keeps a part of a registry item to what each host has: else `shadcn
// add` gives a second host app files that do not compile. The test runs
// oxlint with the config of the repository on files in a temp folder.
import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"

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

// The registry of the temp folder: the part imports what its item lists.
const registry = {
  items: [
    {
      name: "chat-a",
      dependencies: ["lucide-react@1.0.0"],
      registryDependencies: [
        "button",
        "@shadcn/card",
        "https://example.com/r/segmented-control.json",
        "@agents/chat-b",
      ],
      files: [
        {
          path: "web/src/components/chat/part.tsx",
          type: "registry:component",
        },
        {
          path: "web/src/components/chat/helper.ts",
          type: "registry:component",
        },
      ],
    },
    {
      name: "chat-b",
      files: [
        { path: "web/src/components/ai/base.tsx", type: "registry:component" },
      ],
    },
    {
      name: "chat-c",
      files: [
        { path: "web/src/components/ai/other.tsx", type: "registry:component" },
      ],
    },
  ],
}

const partAllowed = `import * as React from "react"
import type { A } from "@jrnxf/agents/chat/client"
import { b } from "@/components/ui/button"
import { c } from "@/components/ui/segmented-control"
import { cc } from "@/components/ui/card"
import { d } from "lucide-react"
import { e } from "@/lib/utils"
import { f } from "@/components/ai/base"
import { g } from "./helper"
`

const partOut = [
  `import { h } from "@/components/ui/badge"`,
  `import { i } from "@/components/ai/other"`,
  `import { j } from "@/api/keys"`,
  `import { k } from "@tanstack/react-router"`,
  `import { l } from "@jrnxf/agents/define"`,
  `import { m } from "node:path"`,
  `import { n } from "../../hooks/use-now"`,
]

const outside = [
  `import { a } from "../../platform/db/runs"`,
  `import type { B } from "@platform/http/api-types"`,
  `import { c } from "@/api/keys"`,
  `import { d } from "@jrnxf/agents/define"`,
  `export { e } from "../../web/src/api/view"`,
  `const f = import("../../platform/config")`,
  `import { g } from "@/chat/client/turns"`,
  `type H = import("../../platform/http/api-types").ApiRun`,
  `import i = require("../../platform/config")`,
  `const j = require("../../platform/config")`,
]

test("chat-wall reports each import across the wall of chat/ or out of a registry item, and no other", async () => {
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
    // The rule finds the root by this name, not by the working folder.
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ name: "@jrnxf/agents" }),
    )
    await mkdir(join(dir, "chat/client"), { recursive: true })
    await writeFile(join(dir, "chat/client/inside.ts"), inside)
    await writeFile(join(dir, "chat/client/outside.ts"), outside.join("\n"))
    // A web file: `@/` is web/src there. A platform file: `@/` is the root.
    await mkdir(join(dir, "web/src/api"), { recursive: true })
    await writeFile(join(dir, "web/src/api/door.ts"), fromOutside)
    await writeFile(join(dir, "registry.json"), JSON.stringify(registry))
    await mkdir(join(dir, "web/src/components/chat"), { recursive: true })
    await writeFile(
      join(dir, "web/src/components/chat/part.tsx"),
      partAllowed + partOut.join("\n"),
    )
    await writeFile(join(dir, "web/src/components/chat/helper.ts"), "")
    // A part that no item lists.
    await writeFile(join(dir, "web/src/components/chat/stray.ts"), "")
    await mkdir(join(dir, "platform/runs"), { recursive: true })
    await writeFile(join(dir, "platform/runs/into.ts"), intoChat.join("\n"))
    const bin = join(root, "node_modules/.bin/oxlint")
    // From the folder above, as an editor opened on a parent folder does.
    const name = basename(dir)
    const paths = ["chat", "web", "platform"].map((p) => join(name, p))
    const out =
      await $`${bin} -c ${join(name, ".oxlintrc.json")} --format json ${paths}`
        .cwd(dirname(dir))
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
      .map(
        (d) =>
          `${relative(dir, resolve(dirname(dir), d.filename))}:${d.labels[0]?.span.line}`,
      )
    expect(found.toSorted()).toEqual(
      [
        ...outside.map((_, i) => `chat/client/outside.ts:${i + 1}`),
        ...intoChat.map((_, i) => `platform/runs/into.ts:${i + 1}`),
        ...partOut.map(
          (_, i) =>
            `web/src/components/chat/part.tsx:${partAllowed.split("\n").length + i}`,
        ),
        "web/src/components/chat/stray.ts:1",
      ].toSorted(),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
