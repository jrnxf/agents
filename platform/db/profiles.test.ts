// The bug: a run reads a profile that the owner did not approve last, or
// the approval of one repository shows on another with the same files.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { profileHash, type ProfileFiles } from "../profile/load"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { approveProfile, getApprovedProfile, getProfile } from "./profiles"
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

const first: ProfileFiles = {
  fileName: "profile.jsonc",
  profile: '{ "version": 1, "limits": { "memoryMb": 4096 } }',
  containerfile: null,
}
const second: ProfileFiles = {
  ...first,
  profile: '{ "version": 1, "limits": { "memoryMb": 6144 } }',
}

async function approve(repository: string, files: ProfileFiles) {
  await approveProfile(db, {
    repository,
    files,
    hash: profileHash(files),
    approvedBy: "owner",
  })
}

test("the last approval is the current profile, and an older one stays readable", async () => {
  await approve("Example/App", first)
  await approve("example/app", second)

  const current = await getApprovedProfile(db, "EXAMPLE/app")
  expect(current?.profile).toBe(second.profile)
  expect(current?.repository).toBe("example/app")

  const older = await getProfile(db, "example/app", profileHash(first))
  expect(older?.profile).toBe(first.profile)
  expect(await getApprovedProfile(db, "example/other")).toBeNull()

  // The same files in another repository are a second approval.
  await approve("example/other", first)
  expect((await getApprovedProfile(db, "example/other"))?.hash).toBe(
    profileHash(first),
  )
  expect((await getApprovedProfile(db, "example/app"))?.hash).toBe(
    profileHash(second),
  )
})

test("an approval refuses a hash that is not the hash of its files", async () => {
  await expect(
    approveProfile(db, {
      repository: "example/app",
      files: first,
      hash: profileHash(second),
      approvedBy: "owner",
    }),
  ).rejects.toThrow()
  expect((await getApprovedProfile(db, "example/app"))?.hash).toBe(
    profileHash(second),
  )
})
