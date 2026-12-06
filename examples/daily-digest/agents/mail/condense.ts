// Turns the items that the model gives to mail.send into the rows of the
// digest mail. The rules run in code, so every digest gets them the same way:
//
// - A top item does not show again in the list.
// - Two or more releases of one project become one row. A GitHub release
//   groups by its repository, and any other item groups by a title of the
//   form "<name> <version>". When a top item is one of them, the top item
//   stays and names the older versions.
// - The count in the headline is the number of distinct links, so a merge
//   never hides an item from the count.

/** One new item, with its one-line summary when the summary adds a fact. */
export type DigestItem = {
  title: string
  link: string
  summary?: string
  /** Links to the same story in other feeds. */
  sources?: readonly string[]
}

/** One of the items that matter most, with the reason in one sentence. */
export type DigestTopItem = {
  title: string
  link: string
  why: string
  sources?: readonly string[]
}

export type DigestContent = {
  top: readonly DigestTopItem[]
  items: readonly DigestItem[]
}

/** A top item as the mail shows it. */
export type TopRow = DigestTopItem & {
  /** The titles of older versions of the same project in this digest. */
  older: readonly string[]
}

/** A row of the list: one item, or a group of releases of one project. */
export type ListRow =
  | ({ kind: "item" } & DigestItem)
  | {
      kind: "releases"
      title: string
      link: string
      count: number
      /** For example "4 nightly · 2 mobile-android-build", or null. */
      breakdown: string | null
      newest: string
    }

export type CondensedDigest = {
  /** The number of distinct links in the digest. */
  count: number
  top: readonly TopRow[]
  rows: readonly ListRow[]
}

type GitHubRelease = { repo: string; tag: string }

/** The repository and the tag of a GitHub release link, else null. */
export function gitHubRelease(link: string): GitHubRelease | null {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return null
  }
  if (url.hostname !== "github.com") return null
  const match = /^\/([^/]+)\/([^/]+)\/releases\/tag\/(.+)$/.exec(url.pathname)
  if (match === null) return null
  return { repo: `${match[1]}/${match[2]}`, tag: decodedTag(match[3]!) }
}

// A link can hold a % that starts no escape, and the decode then throws. The
// raw tag still names the release, so the digest keeps it.
function decodedTag(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

// "datasette 1.0a46" and "claude-code v2.1.334" name a project and a
// version. A title with more words is a story, not a release.
const versionedTitle = /^([A-Za-z][\w.-]*)\s+v?\d+(?:\.\d+)*[\w.+-]*$/

function projectKey(item: { title: string; link: string }): string | null {
  const release = gitHubRelease(item.link)
  if (release !== null) return `github:${release.repo.toLowerCase()}`
  const match = versionedTitle.exec(item.title.trim())
  return match === null ? null : `title:${match[1]!.toLowerCase()}`
}

const versionSegment = /^v?\d/
const hashSegment = /^[0-9a-f]{7,40}$/i
const preLabel = /[-.](nightly|alpha|beta|rc|preview|canary|dev)\b/i

/**
 * The kind of a release, from its tag: the tag path without its version and
 * hash parts ("mobile-ios-build/testflight"), else the pre-release label of
 * the version ("nightly"), else "stable".
 */
export function releaseKind(tag: string): string {
  const named = tag
    .split("/")
    .filter((part) => !versionSegment.test(part) && !hashSegment.test(part))
  if (named.length > 0) return named.join("/")
  return preLabel.exec(tag)?.[1]?.toLowerCase() ?? "stable"
}

function breakdownOf(links: readonly string[]): string | null {
  const counts = new Map<string, number>()
  for (const link of links) {
    const release = gitHubRelease(link)
    if (release === null) return null
    const kind = releaseKind(release.tag)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  if (counts.size < 2) return null
  return [...counts]
    .toSorted((a, b) => b[1] - a[1])
    .map(([kind, count]) => `${count} ${kind}`)
    .join(" · ")
}

/**
 * The rows of the digest. The input order is the feed order, newest first, so
 * the first item of a group is its newest.
 */
export function condenseDigest(content: DigestContent): CondensedDigest {
  const links = new Set<string>()
  for (const entry of [...content.top, ...content.items]) {
    links.add(entry.link)
    for (const source of entry.sources ?? []) links.add(source)
  }

  const shown = new Set<string>()
  for (const entry of content.top) {
    shown.add(entry.link)
    for (const source of entry.sources ?? []) shown.add(source)
  }
  const listed = content.items.filter((item) => {
    if (shown.has(item.link)) return false
    shown.add(item.link)
    return true
  })

  const topKeys = new Map<string, number>()
  for (const [index, entry] of content.top.entries()) {
    const key = projectKey(entry)
    if (key !== null && !topKeys.has(key)) topKeys.set(key, index)
  }

  const groups = new Map<string, DigestItem[]>()
  for (const item of listed) {
    const key = projectKey(item)
    if (key === null) continue
    groups.set(key, [...(groups.get(key) ?? []), item])
  }

  const older: string[][] = content.top.map(() => [])
  const rows: ListRow[] = []
  const done = new Set<string>()
  for (const item of listed) {
    const key = projectKey(item)
    const group = key === null ? undefined : groups.get(key)
    const topIndex = key === null ? undefined : topKeys.get(key)
    if (key === null || group === undefined) {
      rows.push({ kind: "item", ...item })
      continue
    }
    if (topIndex !== undefined) {
      older[topIndex]!.push(item.title)
      continue
    }
    if (group.length === 1) {
      rows.push({ kind: "item", ...item })
      continue
    }
    if (done.has(key)) continue
    done.add(key)
    const release = gitHubRelease(group[0]!.link)
    rows.push({
      kind: "releases",
      title: release
        ? `${release.repo} releases`
        : `${versionedTitle.exec(group[0]!.title)![1]} releases`,
      link: release
        ? `https://github.com/${release.repo}/releases`
        : group[0]!.link,
      count: group.length,
      breakdown: breakdownOf(group.map((member) => member.link)),
      newest: group[0]!.title,
    })
  }

  return {
    count: links.size,
    top: content.top.map((entry, index) => ({
      ...entry,
      older: older[index]!,
    })),
    rows,
  }
}
