import { describe, expect, test } from "bun:test"

import { fileViews, profileOnPage } from "./profile-view"

import type { RepositoryProfileResponse } from "@platform/http/api-types"

// The bug: a push lands while the owner reads the profile page, the live
// stream reloads the page, and Approve sends the hash of text the owner
// never read (run profile spec 3.2).
describe("profileOnPage", () => {
  function profile(
    hash: string,
    status: RepositoryProfileResponse["status"] = "waits",
  ): RepositoryProfileResponse {
    return {
      repository: "example/app",
      commit: hash.slice(0, 1).repeat(40),
      status,
      head: {
        files: {
          fileName: "profile.jsonc",
          profile: `{ "version": 1, "note": "${hash}" }`,
          containerfile: null,
        },
        hash: hash.repeat(64),
        limits: null,
        check: [],
        problems: [],
      },
      approved: null,
      canApprove: true,
      poolMb: 16_384,
    }
  }

  test("a new head keeps the shown content and holds the new read", () => {
    const shown = profile("a")
    const latest = profile("b")

    const page = profileOnPage(shown, latest)

    expect(page.profile.head?.hash).toBe("a".repeat(64))
    expect(page.newer).toBe(latest)
  })

  test("the same head takes the new read, such as an approval", () => {
    const latest = profile("a", "approved")

    const page = profileOnPage(profile("a"), latest)

    expect(page.profile).toBe(latest)
    expect(page.newer).toBeNull()
  })
})

// The bug: the profile files are deleted on the default branch, and the
// page shows no file, though runs still use the approved ones.
test("a removed profile shows the approved files as removed", () => {
  const profile: RepositoryProfileResponse = {
    repository: "example/app",
    commit: "b".repeat(40),
    status: "removed",
    head: null,
    approved: {
      files: {
        fileName: "profile.jsonc",
        profile: '{ "version": 1 }\n',
        containerfile: null,
      },
      hash: "a".repeat(64),
      approvedAt: "2026-12-10T00:00:00.000Z",
      limits: null,
      overPool: false,
    },
    canApprove: false,
    poolMb: 16_384,
  }

  const views = fileViews(profile)

  expect(views.map((view) => [view.path, view.state])).toEqual([
    [".tiller/profile.jsonc", "removed"],
  ])
  expect(views[0]?.diff?.removed).toBe(1)
})
