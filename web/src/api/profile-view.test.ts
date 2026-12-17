import { describe, expect, test } from "bun:test"

import { profileOnPage } from "./profile-view"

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
