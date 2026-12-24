# The owner commit

Status: not built.

Wave 2. Spec: [the owner's git buttons](../spec.md), sections 5.2 and 5.5, rules 1 to 4, and decisions 6.2.1 and 6.2.2.

## What

1. A new `runner/github/commit.ts` with one function that makes an owner commit:
   - It refuses when `HEAD` is not the `head` of the command (`head_moved`).
   - It refuses when a path has a filter whose driver has a `clean` or `process` command (`clean_filter`).
   - It must read `user.name` and `user.email` with `git config --global --get`, then `git config --system --get`, and never from the repo's config, because an agent can write `.git/config`.
   - It runs `git add -N` for each new path, then `git commit --only --no-verify --no-gpg-sign -F - -- <paths>`, with `SAFE_CONFIG`, `NO_TRACE`, and the name and email as `-c` values.
2. `runner/thread/changes.ts` fills `ahead`, `filtered`, `head` and `current` of `PlaceChanges`. It leaves out `ahead` and `head` on the base branch, on a detached `HEAD`, and when the runner has no owner git. `filtered` comes from `git check-attr filter`, which runs no program, with `SAFE_CONFIG` and `NO_TRACE` like every other read.
3. `runner/thread/host.ts` gets a `HostOptions.git` next to `pullRequest`, and a `case` for the git commands. During a turn it refuses with `turn_running`. It keeps a receipt as the `pr.*` case does.
4. `runner/core/core.ts` wires `git`, as it wires `pullRequest`.

## Why

An agent can edit the hooks, the folder config and the global git config (runner issues 24 and 26). An owner commit that ran any of them would run agent code as the owner. Rule 3 keeps a commit from a stale screen, and from a phone command that waited in the mailbox.

## Acceptance check

- The rules of the spec, word for word: "**An owner commit runs no code of the folder.**", "**The commit holds only the ticked files.**", "**A stale view commits nothing.**"
- `bun preflight` passes.

## Tests

1. "an owner commit runs a hook or a clean filter of the folder config": a `pre-commit` hook and a `filter.x.clean` driver each write a marker file. No marker appears.
2. "an owner commit takes a file the owner did not pick": three changed files, two picked. The commit holds two.
3. "an owner commit with a stale head moves the branch".
4. "a git command during a running turn runs".
5. "a repo config name changes the author of an owner commit": `.git/config` sets another `user.name`. The commit keeps the author name of the global config.

## Files

New: `runner/github/commit.ts`, `runner/github/commit.test.ts`. Changed: `runner/thread/changes.ts`, `runner/thread/host.ts`, `runner/core/core.ts`.

## Dependencies

Issue 01. The export of `SAFE_CONFIG` and `NO_TRACE` from `runner/github/git.ts`.
