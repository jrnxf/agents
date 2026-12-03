import { describe, expect, test } from "bun:test"

import { condenseDigest } from "./condense"

const rel = (repo: string, tag: string) =>
  `https://github.com/${repo}/releases/tag/${tag}`

// A short copy of a real run: a burst of app builds, a release that is also a
// top item, a story from two feeds, and two versions of one project.
const content = {
  top: [
    {
      title: "tool v2.1.0",
      link: rel("acme/tool", "v2.1.0"),
      why: "New release.",
    },
    {
      title: "Checker 1.0 is out",
      link: "https://news.example.com/item?id=1",
      why: "A stable release.",
      sources: ["https://blog.example.org/checker"],
    },
    {
      title: "dataset 1.0a46",
      link: "https://blog.example.org/dataset-a46",
      why: "New alpha.",
    },
  ],
  items: [
    { title: "tool v2.1.0", link: rel("acme/tool", "v2.1.0") },
    {
      title: "App Nightly 0.1.14-nightly.2",
      link: rel("acme/app", "v0.1.14-nightly.2"),
    },
    {
      title: "mobile-ios-build/testflight/3.0.0/6cdd991",
      link: rel("acme/app", "mobile-ios-build/testflight/3.0.0/6cdd991"),
    },
    {
      title: "App Nightly 0.1.14-nightly.1",
      link: rel("acme/app", "v0.1.14-nightly.1"),
    },
    { title: "A story", link: "https://news.example.com/item?id=2" },
    {
      title: "Checker 1.0",
      link: "https://blog.example.org/checker",
      summary: "The same story.",
    },
    { title: "dataset 1.0a45", link: "https://blog.example.org/dataset-a45" },
  ],
}

describe("condenseDigest", () => {
  test("groups a burst of releases, drops top repeats and names older versions", () => {
    const digest = condenseDigest(content)

    // Every distinct link counts once, so no merge hides an item.
    expect(digest.count).toBe(9)
    expect(digest.top.map((item) => item.older)).toEqual([
      [],
      [],
      ["dataset 1.0a45"],
    ])
    expect(digest.rows).toEqual([
      {
        kind: "releases",
        title: "acme/app releases",
        link: "https://github.com/acme/app/releases",
        count: 3,
        breakdown: "2 nightly · 1 mobile-ios-build/testflight",
        newest: "App Nightly 0.1.14-nightly.2",
      },
      {
        kind: "item",
        title: "A story",
        link: "https://news.example.com/item?id=2",
      },
    ])
  })

  // Bug: a release link that ends in a bare % fits the mail input, then the
  // decode of its tag throws, and the whole digest fails to send.
  test("keeps a release whose tag does not decode", () => {
    const digest = condenseDigest({
      top: [],
      items: [
        { title: "tool 2.0", link: rel("acme/tool", "v2.0-nightly.1%") },
        { title: "tool 1.9", link: rel("acme/tool", "v1.9") },
      ],
    })

    expect(digest.rows).toEqual([
      {
        kind: "releases",
        title: "acme/tool releases",
        link: "https://github.com/acme/tool/releases",
        count: 2,
        breakdown: "1 nightly · 1 stable",
        newest: "tool 2.0",
      },
    ])
  })
})
