import { expect, test } from "bun:test"

import { createCommand } from "./new-thread"
import { CLAUDE_PROVIDER } from "./providers"
import {
  placeDefault,
  repositoryMode,
  storedSettings,
  withRepositorySettings,
} from "./settings"
import { memoryStorage } from "./threads"

// Issue 10, test 2: "a repository override of where new threads run is
// lost". The repository page writes "New threads run on" and the default
// mode one at a time, and the new thread page reads both after a reload.
test("a repository set to Host keeps it across a mode write and a reload", () => {
  const storage = memoryStorage()
  const page = storedSettings(storage)
  page.write(
    withRepositorySettings(page.read(), "example/app", { runsOn: "host" }),
  )
  page.write(
    withRepositorySettings(page.read(), "example/app", { mode: "plan" }),
  )

  const reloaded = storedSettings(storage).read()
  expect(reloaded.newThreadRunsOn).toBe("mac")
  // A host runner that speaks the protocol: the place chip starts on Host.
  expect(placeDefault(reloaded, "example/app", true)).toBe("host")
  // None yet (decision 0014, item 4): This Mac.
  expect(placeDefault(reloaded, "example/app", false)).toBe("mac")
  expect(placeDefault(reloaded, "example/web", true)).toBe("mac")

  // The default mode goes with the next thread.create of the repository.
  const command = createCommand(
    {
      runner: "runner-01",
      provider: CLAUDE_PROVIDER,
      place: { folder: "/home/user/code/app", repository: "example/app" },
      model: "claude-opus-5-5",
      mode: repositoryMode(reloaded, "example/app", CLAUDE_PROVIDER),
      text: "Fix the start list",
    },
    () => "id",
  )
  expect(command.permissionMode).toBe("plan")

  // "Use the default" for both: the repository leaves the list.
  const cleared = withRepositorySettings(reloaded, "example/app", {
    runsOn: undefined,
    mode: undefined,
  })
  expect(cleared.repositories).toEqual({})
})
