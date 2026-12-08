# 0004: Skills of the agent project load as one plugin

Status: accepted by the owner on 2026-12-08. A live check of the plugin path passed on 2026-12-08. On 2026-12-08 the owner moved the files from the volume to a read-only folder that the host writes.

## Question

An agent project keeps skills that its agents share, such as a test-first skill. How do they reach the `claude` of a sandbox run, without a change to the repository of the run?

## Decision

The platform writes the skills that an agent names in `workspace.skills` into a skill folder of each run, as one local plugin named `shared`, and passes its path with the SDK option `plugins`.

- The service keeps the skill folder of a run on the host, at `DATA_DIR/skills/<run id>/`. The container mounts it read-only at `/run/skills`, outside the volume. Code of the run can read the skills and run their scripts, but cannot change them.
- Each start writes the set of the registry with plain host file calls into `<hash>/`, a hash of the path, the executable bit and the bytes of each file. The set holds `.claude-plugin/plugin.json` and `skills/<name>/`. It comes in by one rename. Nothing syncs it to the disk, so each start writes it again, also with the same hash, and a set that a power loss cut does not stay. The start removes each other set. A changed set gets a new path, and `claude` gets `/run/skills/<hash>`.
- A follow-up or a retry copies only the volume, so it never takes a skill of the run before it. A resume of a container that has no mount, a mount that its agent no longer needs, or a mount whose folder on the host is gone, makes the container again on the same volume.
- The host keeps the executable bit of a file, so a skill can run its script directly.
- The removal of the sandbox of a run removes its skill folder too. The sweeper finds a run by its volume, and the folder goes before the volume, so a leftover folder is tried again.
- `claude` names each skill `shared:<name>`. A skill of the repository with the same name stays a separate skill, so no clash rule is needed in code.
- The init check fails a run whose init frame lacks the plugin `shared` at its folder, or a `shared:<name>` of the set. So a `claude` update that stops the load fails the run at its start, with no silent run without skills.
- An agent with no skills gets the options of a run before this change.

The check on 2026-12-08 ran `claude` 2.1.332 in the sandbox with a plugin in the volume. A second check that day ran it with the plugin in the read-only mount, with the same result. The init frame listed the plugin, `shared:marker-skill` and the repository skill `marker-skill`. `skills: "all"` covered the plugin skill. `settingSources: ["project"]` and `strictMcpConfig` left it loaded. `/shared:marker-skill` gave the model the text of the plugin skill, and `/marker-skill` the text of the repository skill. The SDK did not read the path on the host.

## Options that lost

- **A folder in the volume, written by a script in the sandbox.** Code of the run uses the same user, so it could change a skill during the run, or leave a link or a closed tree for the next start. A follow-up copied the folder along. The script needed a swap by rename, a link check and a cleanup of closed trees, and still could not stop a link that the run made after the check.
- **A copy in `/work/repo/.claude/skills`.** It dirties the work tree, can reach a commit, and clashes with a skill of the repository of the same name.
- **The user skills folder (`$CLAUDE_CONFIG_DIR/skills`).** It needs `"user"` in `settingSources`. That also loads user settings from a folder that code in the sandbox can write.

## Consequences

- Code in the sandbox cannot change a skill during the run. Decision 0003 still treats everything in the sandbox as untrusted. The mount adds one host path to the container, read-only, as the socket folders of the proxies do.
- The model gets only the name and the description of a skill until it calls the `Skill` tool. A rule that must hold in every run belongs in the prompt, not in a skill.
- The live test `tests/live/agent-skills.live.ts` checks the plugin on the real `claude` before each release.
