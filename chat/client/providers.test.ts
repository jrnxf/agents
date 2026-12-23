import { describe, expect, test } from "bun:test"

import { modelLabel, modelLabelOf, readProviders } from "./providers"

describe("modelLabel", () => {
  // The bug: a dated id shows its date as the version, "Opus 5.20260101".
  test.each([
    ["claude-opus-5-5", "Opus 5.5"],
    ["claude-haiku-4-5-20251001", "Haiku 4.5"],
    ["claude-opus-5-20260101", "Opus 5"],
    ["opus", "opus"],
  ])("%s shows as %s", (id, label) => {
    expect(modelLabel(id)).toBe(label)
  })
})

describe("modelLabelOf", () => {
  // The bug: the runner sends the model "" for a thread on the default model
  // of Claude Code, and the model pick and the panel showed an empty name.
  test("the empty model shows as Default", () => {
    expect(modelLabelOf("")).toBe("Default")
  })
})

// The bug: a newer runner adds a reason why a provider is not ready, and an
// older app fails to read the whole provider list, so it can start no thread.
test("a reason that the app does not know still gives the provider list", async () => {
  const provider = (notReady: string) => ({
    id: "codex",
    label: "Codex",
    kind: "codex",
    ready: false,
    notReady,
    models: [],
    defaultModel: "",
    modes: [],
    defaultMode: "",
  })
  const body = { providers: [provider("signed_out"), provider("rate_limited")] }
  const providers = await readProviders(async () => Response.json(body))

  expect(providers.map((p) => p.notReady)).toEqual(["signed_out", undefined])
})
