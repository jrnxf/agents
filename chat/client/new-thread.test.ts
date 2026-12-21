import { expect, test } from "bun:test"

import { createCommand } from "./new-thread"
import { CLAUDE_PROVIDER } from "./providers"
import { DEFAULT_SETTINGS, repositoryMode } from "./settings"

// The risk: the runner refuses a `thread.create` with no mode, so a
// repository with no mode setting must still name one: the default mode of
// the provider.
test("a new thread with no repository mode sends no mode", () => {
  const ids = ["command", "thread", "draft"].values()
  const mode = repositoryMode(DEFAULT_SETTINGS, "jrnxf/app", CLAUDE_PROVIDER)
  const command = createCommand(
    {
      runner: "runner-01",
      place: { folder: "/home/user/code/app", repository: "jrnxf/app" },
      model: "claude-sonnet-5-5",
      mode,
      text: "  Fix the start list\n",
    },
    () => ids.next().value ?? "",
  )
  expect(mode).toBeNull()
  expect(command).toEqual({
    type: "thread.create",
    id: "command",
    thread: "thread",
    runner: "runner-01",
    place: { folder: "/home/user/code/app", repository: "jrnxf/app" },
    provider: "claude",
    model: "claude-sonnet-5-5",
    permissionMode: CLAUDE_PROVIDER.defaultMode,
    message: { id: "draft", text: "Fix the start list" },
  })
})
