// The network level of a run (M4 6.15, D25, D26). The level is a setting of
// the repository, which the owner picks in the web app. The agent file caps
// it with `workspace.maxNetwork`. A run gets the lower of the two.

/** What a process in the sandbox reaches through the egress proxy (M4 6.8). */
export type NetworkLevel = "none" | "limited" | "full"

/** The levels, lowest first. */
export const networkLevels: readonly NetworkLevel[] = [
  "none",
  "limited",
  "full",
]

/** The level of a repository with no setting, and the cap of an agent file with none. */
export const DEFAULT_NETWORK: NetworkLevel = "limited"

export function isNetworkLevel(value: unknown): value is NetworkLevel {
  return networkLevels.includes(value as NetworkLevel)
}

/**
 * The platform list of `limited` (M4 6.15): package registries and GitHub
 * downloads. The sandbox holds no GitHub credential, so `github.com` serves
 * public downloads only. A new host here is an "ask first" item (SPEC.md 14):
 * each one is a way out for the source of the repository (S11).
 */
export const LIMITED_HOSTS: readonly string[] = [
  // npm and Bun
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  // Rust
  "crates.io",
  "index.crates.io",
  "static.crates.io",
  // Python
  "pypi.org",
  "files.pythonhosted.org",
  // Go
  "proxy.golang.org",
  "sum.golang.org",
  // Ruby
  "rubygems.org",
  "index.rubygems.org",
  // GitHub downloads
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
  "raw.githubusercontent.com",
  "release-assets.githubusercontent.com",
]

/** The lower of two levels. */
export function lowerNetwork(a: NetworkLevel, b: NetworkLevel): NetworkLevel {
  return networkLevels.indexOf(a) < networkLevels.indexOf(b) ? a : b
}

/** The level of a run: the lower of the level of its repository and the cap of its agent. */
export function runNetwork(
  repository: NetworkLevel,
  cap: NetworkLevel,
): NetworkLevel {
  return lowerNetwork(repository, cap)
}

/**
 * What the egress proxy of a run carries. `limited` names its hosts: the
 * platform list and the `egress` hosts of the agent file.
 */
export type EgressNetwork =
  | { level: "none" }
  | { level: "limited"; hosts: readonly string[] }
  | { level: "full" }

/** The egress of a run at a level, with the `egress` hosts of its agent file. */
export function egressNetwork(
  level: NetworkLevel,
  agentHosts: readonly string[],
): EgressNetwork {
  if (level === "none" || level === "full") return { level }
  const hosts = [...LIMITED_HOSTS]
  for (const host of agentHosts) {
    if (!hosts.includes(host.toLowerCase())) hosts.push(host.toLowerCase())
  }
  return { level, hosts }
}
