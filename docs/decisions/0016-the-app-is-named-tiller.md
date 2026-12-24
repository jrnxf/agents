# 0016: The app is named tiller

Status: the owner picked the name on 2026-12-22. The two repository renames ran on 2026-12-22, at about 21:50 UTC.

## Question

Decision [0014](0014-thread-system-plan.md), item 7, used the name "agents" for now and left the final name as a task of its own. The task had to close before the first build of the desktop app that leaves the Mac, because the app id and the link scheme reach other machines. What is the name, and how is it written?

## Decision

**The app is named tiller.** It is written in lower case in each place: the app menu, the Dock label, the `.app` folder, the push title, the README and the docs. A sentence that starts with the name keeps it in lower case.

| Topic | Decision |
|---|---|
| Name | `tiller` |
| Capitals | Never |
| Repository | This repository is `jrnxf/tiller`. The old project that had the name first moved to a new name. GitHub redirects `jrnxf/agents` to `jrnxf/tiller` |
| Package name | `@jrnxf/tiller` in `package.json`. It is not published to npm (see below) |
| npm | The app leaves npm. No release goes to npm, and no new package name goes there. The owner may deprecate `@jrnxf/agents` |
| The brand | The leaf and the wordmark of the old project, in a separate change. The owner confirmed the mock on 2026-12-22 |
| The identifiers | The package, the CLI, the bundle id, the link scheme, the launch agent, the folders and the client name. The [tiller identifiers spec](../specs/tiller-identifiers/spec.md) plans them |

## The data

| Fact | Source |
|---|---|
| The unscoped npm name `tiller` belongs to a MongoDB library for TypeScript (latest 1.0.1) | The npm registry, read on 2026-12-22 |
| `@jrnxf/tiller` is free on npm. The owner holds the `@jrnxf` scope, because the owner published `@jrnxf/agents` there | The npm registry, read on 2026-12-22 |
| Homebrew has no formula and no cask named `tiller` | Checked on 2026-12-22 by the session that picked the name |
| The old project had 0 stars, 0 forks, 2 open issues and no GitHub release | The GitHub API, read on 2026-12-22 |

## The options

| Option | Why it lost, or won |
|---|---|
| `tiller`, in lower case | Picked by the owner |
| "agents" for good | It is the plural of the thing the app runs, so the name of the screen "Agents" and the name of the app read the same. The `bunx agents` command already runs a different package (README) |
| `@jrnxf/tiller` on npm | The owner dropped npm on 2026-12-22. The package name stays scoped all the same: a registry lookup of the unscoped `tiller` gets the MongoDB library, and nobody but the owner can publish under `@jrnxf` |

## Consequences

- Every spec, closed issue file and decision says "tiller" (the owner, 2026-12-24). Only the identifiers spec and its issues name the old values, in their "Now" columns. A line of this decision or of decision 0014 that names the old name as the thing that was renamed keeps it.
- "Agents" stays as the name of the screen and as the plural of agent, for example in `web/src/components/nav.ts`. The `AGENTS.md` file stays. The project folder becomes `.tiller/`, and the environment variables become `TILLER_*`. The code reads only `.tiller/` and the `TILLER_*` names, with no fallback to the old folder or the old names (the identifiers spec, section 5.8).
- The name "tiller" in an old pin, an old note or an old tag can mean the old project. The identifiers spec gives the plan for each case.
- The npm package `@jrnxf/agents` gets no new version. The owner picked its replacement on 2026-12-23: the app installs from the GitHub release file, and reads the agents and skills from `~/.config/tiller` (identifiers spec, section 4).
