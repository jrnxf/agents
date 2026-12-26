// The approval of a run profile (docs/specs/run-profile/spec.md 3.2). The
// bugs: "the owner approves a profile that changed on the default branch
// after the page showed it", "an approval leaves the profile in Needs you",
// and "the owner approves a profile whose memory is over the pool, so its
// runs never start", "an older read of the head replaces a newer one",
// "a repository that the App lost stays in Needs you forever", "an
// approved profile that no longer fits the pool is not in Needs you", and
// "after the profile files are deleted, the page says that runs use the
// default sandbox, but runs keep the approved profile, and Needs you stays
// empty".

import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { recordProfileHead, waitingProfiles } from "../db/profile-heads"
import { getApprovedProfile, getProfile } from "../db/profiles"
import { LostRepositoryError } from "../repo/mirror"
import { createProfileHeads, ProfileApprovalError } from "./heads"
import { PROFILE_DIR } from "./load"
import { currentRunProfile } from "./run"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

/** A default branch whose files the test changes between two reads. */
function branch() {
  const state = {
    commit: "a".repeat(40),
    files: new Map<string, string>(),
    lost: false,
  }
  const mirrors = {
    head: async (repository: string) => {
      if (state.lost) throw new LostRepositoryError(`Lost ${repository}.`)
      return state.commit
    },
    files: async (
      _repository: string,
      _commit: string,
      paths: readonly string[],
    ) =>
      paths.map((path) => {
        const text = state.files.get(path)
        return text === undefined ? null : new TextEncoder().encode(text)
      }),
    exists: async (_r: string, _c: string, paths: readonly string[]) =>
      paths.map((path) => state.files.has(path)),
  }
  function push(commit: string, profile: string) {
    state.commit = commit.repeat(40)
    state.files.set(`${PROFILE_DIR}/profile.jsonc`, profile)
  }
  /** A commit that deletes the profile files. */
  function remove(commit: string) {
    state.commit = commit.repeat(40)
    state.files.clear()
  }
  /** The GitHub App loses the repository. */
  function lose() {
    state.lost = true
  }
  return { mirrors, push, remove, lose }
}

async function failureOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (caught: unknown) => caught,
  )
}

test("approve refuses content that is not the head, and keeps the head it showed", async () => {
  const { mirrors, push } = branch()
  const heads = createProfileHeads({ db, mirrors, poolMb: 16_384 })
  push("b", '{ "version": 1, "limits": { "memoryMb": 4096 } }')
  const shown = await heads.view("example/app")
  expect(shown.status).toBe("waits")
  expect(shown.canApprove).toBe(true)
  expect((await heads.waiting()).map((row) => row.repository)).toContain(
    "example/app",
  )

  // A push lands while the owner reads the page.
  push("c", '{ "version": 1, "limits": { "memoryMb": 8192 } }')
  const refused = await failureOf(
    heads.approve("example/app", shown.head?.hash ?? ""),
  )

  expect(refused).toBeInstanceOf(ProfileApprovalError)
  expect((refused as ProfileApprovalError).code).toBe("changed")
  expect(await getApprovedProfile(db, "example/app")).toBeNull()

  const again = await heads.view("example/app")
  const approved = await heads.approve("example/app", again.head?.hash ?? "")

  expect(approved.status).toBe("approved")
  expect(approved.canApprove).toBe(false)
  const row = await getApprovedProfile(db, "example/app")
  expect(row?.hash).toBe(again.head?.hash ?? "")
  expect(row?.profile).toContain("8192")
  expect((await heads.waiting()).map((r) => r.repository)).not.toContain(
    "example/app",
  )
})

test("a profile over the memory of the pool has no Approve, and approve refuses it", async () => {
  const { mirrors, push } = branch()
  const heads = createProfileHeads({ db, mirrors, poolMb: 4096 })
  push("d", '{ "version": 1, "limits": { "memoryMb": 6144 } }')

  const shown = await heads.view("example/big")

  expect(shown.canApprove).toBe(false)
  expect(shown.head?.problems.join(" ")).toContain("SANDBOX_MEMORY_TOTAL_MB")
  const refused = await failureOf(
    heads.approve("example/big", shown.head?.hash ?? ""),
  )
  expect((refused as ProfileApprovalError).code).toBe("refused")
  expect(await getApprovedProfile(db, "example/big")).toBeNull()
})

test("an approved profile that no longer fits the pool waits in Needs you", async () => {
  const { mirrors, push } = branch()
  const before = createProfileHeads({ db, mirrors, poolMb: 16_384 })
  push("e", '{ "version": 1, "limits": { "memoryMb": 8192 } }')
  const shown = await before.view("example/shrunk")
  await before.approve("example/shrunk", shown.head?.hash ?? "")

  // The host restarts with a lower SANDBOX_MEMORY_TOTAL_MB, before any read.
  const after = createProfileHeads({ db, mirrors, poolMb: 4096 })

  const row = (await after.waiting()).find(
    (profile) => profile.repository === "example/shrunk",
  )
  expect(row?.state).toBe("invalid")
})

test("a repository that the App lost leaves Needs you", async () => {
  const { mirrors, push, lose } = branch()
  const heads = createProfileHeads({ db, mirrors, poolMb: 16_384 })
  push("f", '{ "version": 1 }')
  await heads.view("example/gone")
  expect((await heads.waiting()).map((row) => row.repository)).toContain(
    "example/gone",
  )

  lose()

  expect(await failureOf(heads.view("example/gone"))).toBeInstanceOf(
    LostRepositoryError,
  )
  expect((await heads.waiting()).map((row) => row.repository)).not.toContain(
    "example/gone",
  )
})

test("an older read of the head never replaces a newer one", async () => {
  const read = {
    repository: "example/race",
    commit: "1".repeat(40),
    hash: null,
  }
  // The newer read found no profile. The older read ends after it.
  await recordProfileHead(db, {
    ...read,
    state: "none",
    readAt: new Date(2_000_000),
  })
  await recordProfileHead(db, {
    ...read,
    state: "invalid",
    readAt: new Date(1_000_000),
  })

  expect(
    (await waitingProfiles(db)).map((row) => row.repository),
  ).not.toContain("example/race")
})

test("a deleted profile keeps its approval and waits in Needs you until the owner approves the removal", async () => {
  const { mirrors, push, remove } = branch()
  const heads = createProfileHeads({ db, mirrors, poolMb: 16_384 })
  push("1", '{ "version": 1, "limits": { "memoryMb": 8192 } }')
  const shown = await heads.view("example/removed")
  await heads.approve("example/removed", shown.head?.hash ?? "")
  const hash = shown.head?.hash ?? ""

  remove("2")
  const page = await heads.view("example/removed")

  expect(page.status).toBe("removed")
  expect(page.approved?.hash).toBe(hash)
  expect((await currentRunProfile(db, "example/removed")).hash).toBe(hash)
  const need = (await heads.waiting()).find(
    (row) => row.repository === "example/removed",
  )
  expect(need?.state).toBe("removed")

  const after = await heads.remove("example/removed", hash)

  expect(after.status).toBe("none")
  expect(after.approved).toBeNull()
  expect((await currentRunProfile(db, "example/removed")).hash).toBeNull()
  expect((await heads.waiting()).map((row) => row.repository)).not.toContain(
    "example/removed",
  )
  // A workspace that names the hash still finds its profile.
  expect(await getProfile(db, "example/removed", hash)).not.toBeNull()
})

test("approve removal refuses when the files come back or the approval is not the one shown", async () => {
  const { mirrors, push, remove } = branch()
  const heads = createProfileHeads({ db, mirrors, poolMb: 16_384 })
  push("3", '{ "version": 1, "limits": { "memoryMb": 8192 } }')
  const first = await heads.view("example/back")
  await heads.approve("example/back", first.head?.hash ?? "")
  const hash = first.head?.hash ?? ""
  remove("4")
  await heads.view("example/back")

  // The files come back while the owner reads the page.
  push("5", '{ "version": 1, "limits": { "memoryMb": 8192 } }')
  const back = await failureOf(heads.remove("example/back", hash))

  expect((back as ProfileApprovalError).code).toBe("changed")
  expect((await getApprovedProfile(db, "example/back"))?.hash).toBe(hash)

  // The page showed another approval than the current one.
  remove("6")
  const other = await failureOf(heads.remove("example/back", "0".repeat(64)))

  expect((other as ProfileApprovalError).code).toBe("changed")
  expect((await getApprovedProfile(db, "example/back"))?.hash).toBe(hash)
})

test("approve removal in one repository keeps the same profile approved in another", async () => {
  const { mirrors, push, remove } = branch()
  const heads = createProfileHeads({ db, mirrors, poolMb: 16_384 })
  // The same files in two repositories have the same hash.
  push("7", '{ "version": 1, "limits": { "memoryMb": 6144 } }')
  const shown = await heads.view("example/one")
  const hash = shown.head?.hash ?? ""
  await heads.approve("example/one", hash)
  await heads.approve("example/two", hash)

  remove("8")
  await heads.remove("example/one", hash)

  expect(await getApprovedProfile(db, "example/one")).toBeNull()
  expect((await getApprovedProfile(db, "example/two"))?.hash).toBe(hash)
})
