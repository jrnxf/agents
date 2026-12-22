// The tests of the trust mark (runner issue 12, runner spec 5.11). A hook or
// an MCP server of a folder runs code on the Mac on the first turn, so the
// thread host refuses `thread.create` in a folder that the owner did not
// trust. Each test runs the core with the fake driver, and sends commands as
// the app does (the socket) and as the line to the hub will (`command` of
// the core).
import {
  PROTOCOL_VERSION,
  REFUSAL,
  type Command,
  type Receipt,
  type Repository,
} from "@jrnxf/agents/chat/protocol"
import { Database } from "bun:sqlite"
import { afterEach, describe, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { startRunner, type Runner } from "../core/core"
import { makeFakeDriver, stoppedResult, type FakeTurn } from "../drivers/fake"
import { startServer } from "../server/server"
import { openStore, STORE_FILE } from "../store/store"

const cleanups: (() => void | Promise<void>)[] = []

/** A turn that stands still until the test ends. */
const holdTurn = (): FakeTurn => ({
  steps: [{ kind: "hold" }],
  result: { ...stoppedResult, status: "success", subtype: "success" },
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup()
})

/** A new folder, at its real path (the temp folder of macOS is a link). */
function tempFolder(prefix: string): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

type Harness = {
  core: Runner
  /** One request on the socket, as the app sends it. */
  socket(
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<Response>
}

function harness(folder = tempFolder("runner-trust-")): Harness {
  const core = startRunner({
    folder,
    makeDriver: ({ sink }) => makeFakeDriver({ sink, script: holdTurn }),
    keepAwake: { setTurns() {}, stop() {} },
  })
  cleanups.push(() => core.stop())
  const server = startServer({ folder, core, name: "test mac" })
  cleanups.push(() => server.stop())
  return {
    core,
    socket: (path, init = {}) =>
      fetch(`http://runner${path}`, {
        method: init.method ?? "GET",
        headers: {
          "Protocol-Version": String(PROTOCOL_VERSION),
          "content-type": "application/json",
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        unix: server.path,
      } as RequestInit),
  }
}

function create(
  core: Runner,
  folder: string,
  more: Record<string, unknown> = {},
): Command {
  return {
    id: crypto.randomUUID(),
    thread: crypto.randomUUID(),
    type: "thread.create",
    runner: core.id,
    place: { folder },
    provider: "fake",
    model: "m",
    permissionMode: "default",
    message: { id: crypto.randomUUID(), text: "Go." },
    ...more,
  } as Command
}

/** Sends a command on the socket, as the app does. */
async function sendOnSocket(h: Harness, command: Command): Promise<Receipt> {
  const answer = await h.socket(`/v1/threads/${command.thread}/commands`, {
    method: "POST",
    body: command,
  })
  expect(answer.status).toBe(200)
  return (await answer.json()) as Receipt
}

async function trust(h: Harness, folder: string): Promise<Repository> {
  const answer = await h.socket("/v1/repositories", {
    method: "POST",
    body: { folder, trust: true },
  })
  expect(answer.status).toBe(200)
  return (await answer.json()) as Repository
}

async function list(h: Harness): Promise<Repository[]> {
  const answer = await h.socket("/v1/repositories")
  return ((await answer.json()) as { repositories: Repository[] }).repositories
}

function refusal(receipt: Receipt): string | undefined {
  return receipt.state === "refused" ? receipt.reason.code : undefined
}

describe("the trust mark", () => {
  test("a thread from the hub starts in a folder that the owner never trusted", async () => {
    const h = harness()
    const folder = tempFolder("runner-trust-place-")
    const fromApp = create(h.core, folder)
    const fromHub = create(h.core, folder)

    expect(refusal(await sendOnSocket(h, fromApp))).toBe(
      REFUSAL.folderUntrusted,
    )
    const receipt = await h.core.command(fromHub)
    expect(receipt).toEqual({
      command: fromHub.id,
      state: "refused",
      reason: {
        code: REFUSAL.folderUntrusted,
        message: "Trust this folder on the Mac first.",
      },
    })
    expect(h.core.threads()).toEqual([])
    expect(h.core.log(fromApp.thread)).toBeNull()
    expect(h.core.log(fromHub.thread)).toBeNull()

    // A mark through the socket lets the same command start.
    await trust(h, folder)
    expect((await h.core.command(fromHub)).state).toBe("accepted")
  })

  test("a command sets a trust mark", async () => {
    const h = harness()
    const parent = tempFolder("runner-trust-parent-")
    const below = join(parent, "below")
    mkdirSync(below)
    const other = tempFolder("runner-trust-other-")
    await trust(h, parent)
    const before = await list(h)

    // A field that names a mark, on the place and on the command.
    const marked = create(h.core, other, {
      trust: true,
      trusted: true,
      place: { folder: other, trust: true, trusted: true },
    })
    expect(refusal(await sendOnSocket(h, marked))).toBe(REFUSAL.folderUntrusted)
    expect(refusal(await h.core.command(marked))).toBe(REFUSAL.folderUntrusted)

    // A thread in a trusted folder below joins the list with no mark.
    const inside = create(h.core, below, { trust: true })
    expect((await h.core.command(inside)).state).toBe("accepted")
    const update = {
      id: crypto.randomUUID(),
      thread: inside.thread,
      type: "thread.update",
      title: "A title",
      trust: true,
      trusted: true,
    } as unknown as Command
    expect((await sendOnSocket(h, update)).state).toBe("accepted")
    expect((await h.core.command(update)).state).toBe("accepted")

    let after = await list(h)
    for (let i = 0; i < 100 && after.length === before.length; i += 1) {
      await Bun.sleep(5)
      after = await list(h)
    }
    expect(after.filter((row) => row.trusted)).toEqual(
      before.filter((row) => row.trusted),
    )
    expect(after.find((row) => row.folder === below)).toMatchObject({
      trusted: false,
      trustedAt: null,
    })
    expect(after.some((row) => row.folder === other)).toBe(false)
  })

  test("a link inside a trusted folder trusts the folder it points to", async () => {
    const h = harness()
    const trusted = tempFolder("runner-trust-mark-")
    const outside = tempFolder("runner-trust-outside-")
    symlinkSync(outside, join(trusted, "link"))
    await trust(h, trusted)

    // The link, and a `..` out of the trusted folder, are checked at the
    // real path, and refused.
    const viaLink = create(h.core, join(trusted, "link"))
    const viaDots = create(h.core, `${trusted}/../${outside.split("/").pop()}`)
    expect(refusal(await h.core.command(viaLink))).toBe(REFUSAL.folderUntrusted)
    expect(refusal(await h.core.command(viaDots))).toBe(REFUSAL.folderUntrusted)

    // A link to a folder inside it runs at the real path.
    mkdirSync(join(trusted, "app"))
    symlinkSync(join(trusted, "app"), join(outside, "app-link"))
    const viaInnerLink = create(h.core, join(outside, "app-link"))
    expect((await h.core.command(viaInnerLink)).state).toBe("accepted")
    const summary = h.core
      .threads()
      .find((one) => one.id === viaInnerLink.thread)
    expect(summary?.place.folder).toBe(join(trusted, "app"))
  })

  test("a folder whose name starts like a trusted folder is trusted", async () => {
    const h = harness()
    const root = tempFolder("runner-trust-names-")
    for (const name of ["b", "bc", join("b", "c")]) mkdirSync(join(root, name))
    await trust(h, join(root, "b"))

    const below = create(h.core, join(root, "b", "c"))
    const sameStart = create(h.core, join(root, "bc"))
    const above = create(h.core, root)
    expect((await h.core.command(below)).state).toBe("accepted")
    expect(refusal(await h.core.command(sameStart))).toBe(
      REFUSAL.folderUntrusted,
    )
    expect(refusal(await h.core.command(above))).toBe(REFUSAL.folderUntrusted)

    // A case change of the name finds the same folder on a volume that
    // ignores case, and stores its name as the disk has it.
    const upper = create(h.core, join(root, "B", "c"))
    const receipt = await h.core.command(upper)
    if (receipt.state === "accepted") {
      const place = h.core
        .threads()
        .find((one) => one.id === upper.thread)?.place
      expect(place?.folder).toBe(join(root, "b", "c"))
    } else {
      expect(refusal(receipt)).toBe(REFUSAL.folderUntrusted)
    }
  })
})

describe("the marks of the first start", () => {
  /**
   * A store of the first round: the tables of schema version 3, with a
   * thread in each folder. The version 4 step adds the list and its marks.
   */
  function firstRoundStore(places: string[]): string {
    const folder = tempFolder("runner-trust-store-")
    openStore({ folder }).close()
    const db = new Database(join(folder, STORE_FILE))
    db.exec("DROP TABLE repositories")
    db.exec("DROP TABLE worktrees")
    for (const place of places) {
      db.query(
        "INSERT INTO threads (id, log_id, provider, place) VALUES (?, ?, 'fake', ?)",
      ).run(
        crypto.randomUUID(),
        crypto.randomUUID(),
        JSON.stringify({ folder: place }),
      )
    }
    db.exec("PRAGMA user_version = 3")
    db.close()
    return folder
  }

  test("an old thread stops at the trust dialog after the update", async () => {
    const one = tempFolder("runner-trust-old-")
    const two = tempFolder("runner-trust-old-")
    const gone = join(one, "gone")
    const h = harness(firstRoundStore([one, join(two, "."), one, gone]))

    const rows = await list(h)
    expect(rows.map((row) => row.folder).toSorted()).toEqual(
      [one, two].toSorted(),
    )
    expect(rows.every((row) => row.trusted && row.exists)).toBe(true)
    expect((await h.core.command(create(h.core, one))).state).toBe("accepted")
  })

  test("an old thread in the home folder trusts each repository", async () => {
    const home = realpathSync(homedir())
    const h = harness(firstRoundStore([home, dirname(home), "/"]))

    expect(await list(h)).toEqual([])
  })
})
