// The approval of a run profile (docs/specs/run-profile/spec.md 3.2). The
// bugs: "the owner approves a profile that changed on the default branch
// after the page showed it", "an approval leaves the profile in Needs you",
// and "the owner approves a profile whose memory is over the pool, so its
// runs never start".

import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { waitingProfiles } from "../db/profile-heads"
import { getApprovedProfile } from "../db/profiles"
import { createProfileHeads, ProfileApprovalError } from "./heads"
import { PROFILE_DIR } from "./load"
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
  const state = { commit: "a".repeat(40), files: new Map<string, string>() }
  const mirrors = {
    head: async () => state.commit,
    file: async (_repository: string, _commit: string, path: string) => {
      const text = state.files.get(path)
      return text === undefined ? null : new TextEncoder().encode(text)
    },
  }
  function push(commit: string, profile: string) {
    state.commit = commit.repeat(40)
    state.files.set(`${PROFILE_DIR}/profile.jsonc`, profile)
  }
  return { mirrors, push }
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
  expect((await waitingProfiles(db)).map((row) => row.repository)).toContain(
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
  expect((await waitingProfiles(db)).map((r) => r.repository)).not.toContain(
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
