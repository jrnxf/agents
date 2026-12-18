import { expect, test } from "bun:test"

import { MARK_MAX_BYTES, rankMarkPaths } from "./marks"

const files = (...paths: string[]) => paths.map((path) => ({ path, size: 500 }))

// The bug: a repository that keeps its favicon where its build reads it
// (web/public, site/src, crates/<name>/www) shows two letters, not its icon.
// The trees are cut from real repositories of the service.
test("a favicon outside the root folders is the mark of the repository", () => {
  const cases: [{ path: string; size: number }[], string | undefined][] = [
    [
      files(
        "assets/icon.svg",
        "docs/images/logo.svg",
        "web/icons/app-icon.svg",
        "web/public/favicon.svg",
      ),
      "web/public/favicon.svg",
    ],
    [
      files("admin/public/favicon.svg", "public/favicon.svg"),
      "public/favicon.svg",
    ],
    [
      files("assets/logo/vxr-app-icon.svg", "crates/vxr-web/www/favicon.svg"),
      "crates/vxr-web/www/favicon.svg",
    ],
    [files("src/app.ts", "docs/images/logo.svg"), "docs/images/logo.svg"],
    [files("node_modules/x/favicon.svg", "tests/fixtures/icon.svg"), undefined],
    [
      [{ path: "favicon.svg", size: MARK_MAX_BYTES + 1 }, ...files("logo.svg")],
      "logo.svg",
    ],
  ]
  for (const [tree, mark] of cases) {
    expect(rankMarkPaths(tree)[0]).toBe(mark)
  }
})
