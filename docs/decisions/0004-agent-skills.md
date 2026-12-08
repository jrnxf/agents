# 0004: Skills of the agent project load as one plugin

Status: accepted by the owner on 2026-12-08. A live check of the plugin path passed on 2026-12-08.

## Question

An agent project keeps skills that its agents share, such as a test-first skill. How do they reach the `claude` of a sandbox run, without a change to the repository of the run?

## Decision

The platform writes the skills that an agent names in `workspace.skills` into the volume of each run, as one local plugin named `shared`, and passes its path with the SDK option `plugins`.

- The folder is `/work/.agent-skills/<hash>/`. It holds `.claude-plugin/plugin.json` and `skills/<name>/`. The hash covers the names and the bytes of the skill set. A follow-up copies the volume of the run before it, so a changed set gets a new folder, and only that folder is passed. A skill that the owner removed does not load from the old one.
- A marker file is written last. A folder with the marker is not written again, so a resume costs one read.
- `claude` names each skill `shared:<name>`. A skill of the repository with the same name stays a separate skill, so no clash rule is needed in code.
- The init check fails a run whose init frame lacks a `shared:<name>` of the set. So a `claude` update that stops the load fails the run at its start, with no silent run without skills.
- An agent with no skills gets the options of a run before this change.

The check on 2026-12-08 ran `claude` 2.1.332 in the sandbox with a plugin in the volume. The init frame listed the plugin, `shared:marker-skill` and the repository skill `marker-skill`. `skills: "all"` covered the plugin skill. `settingSources: ["project"]` and `strictMcpConfig` left it loaded. `/shared:marker-skill` gave the model the text of the plugin skill, and `/marker-skill` the text of the repository skill. The SDK did not read the path on the host.

## Options that lost

- **A copy in `/work/repo/.claude/skills`.** It dirties the work tree, can reach a commit, and clashes with a skill of the repository of the same name.
- **The user skills folder (`$CLAUDE_CONFIG_DIR/skills`).** It needs `"user"` in `settingSources`. That also loads user settings from a folder that code in the sandbox can write.

## Consequences

- The volume is writable by code in the sandbox, so that code can change a skill. Decision 0003 already treats everything in the sandbox as untrusted, and a skill is only text for the `claude` of the same sandbox.
- The model gets only the name and the description of a skill until it calls the `Skill` tool. A rule that must hold in every run belongs in the prompt, not in a skill.
- The live test `tests/live/agent-skills.live.ts` checks the plugin on the real `claude` before each release.
