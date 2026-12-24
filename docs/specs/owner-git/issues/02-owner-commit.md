# The owner commit

Status: built.

Wave 2. Spec: [the owner's git buttons](../spec.md), sections 5.2 and 5.5, rules 1 to 4, and decisions 6.2.1 and 6.2.2.

## What

1. A new `runner/github/commit.ts` with one function that makes an owner commit:
   - It refuses when `HEAD` is not the `head` of the command (`head_moved`).
   - It refuses when a path has a filter whose driver has a `clean` or `process` command (`clean_filter`).
   - It must read `user.name` and `user.email` with `git config --global --includes --get`, then `git config --system --includes --get`, and never from the repo's config, because an agent can write `.git/config`.
   - It refuses on the base branch or a detached `HEAD` (`head_moved`).
   - It refuses a path that starts with `/` or `-`, or has a `..`, `.` or empty part, and more than `PLACE_FILES_CAP` paths (`git_failed`).
   - It refuses when `user.name` or `user.email` is missing from both (`git_failed`).
   - It runs `git add -N` for each new path, then `git commit --only --no-verify --no-gpg-sign -F - -- <paths>`, with `SAFE_CONFIG`, `NO_TRACE` and `GIT_LITERAL_PATHSPECS=1`. The name and email go in `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME` and `GIT_COMMITTER_EMAIL`, not in `-c` values (spec section 5.2, step 5).
2. `runner/thread/changes.ts` fills `ahead`, `filtered`, `head` and `current` of `PlaceChanges`. It leaves out `ahead` and `head` on the base branch, on a detached `HEAD`, and when the runner has no owner git. `filtered` comes from `git check-attr filter`, which runs no program, with `SAFE_CONFIG` and `NO_TRACE` like every other read.
3. `runner/thread/host.ts` gets a `HostOptions.git` next to `pullRequest`, and a `case` for the git commands. During a turn it refuses with `turn_running`. It keeps a receipt as the `pr.*` case does.
4. `runner/core/core.ts` wires `git`, as it wires `pullRequest`.

## Why

An agent can edit the hooks, the folder config and the global git config (runner issues 24 and 26). An owner commit that ran any of them would run agent code as the owner. Rule 3 keeps a commit from a stale screen, and from a phone command that waited in the mailbox.

## Acceptance check

- The rules of the spec, word for word: "**An owner commit runs no code of the folder.**", "**The commit holds only the ticked files.**", "**A stale view commits nothing.**"
- `bun preflight` passes.

## Tests

1. "an owner commit runs a hook or a clean filter of the folder config": a `post-commit` hook, through a `core.hooksPath` in `.git/config`, and a `filter.x.clean` driver each write a marker file. No marker appears. `--no-verify` alone does not stop a `post-commit` hook.
2. "an owner commit takes a file the owner did not pick": three changed files, two picked. The commit holds two.
3. "an owner commit with a stale head moves the branch".
4. "a git command during a running turn runs".
5. "a repo config name changes the author of an owner commit": `.git/config` sets another `user.name`, `author.name` and `committer.name`. The commit keeps the name and email of the global config, as author and as committer.
6. "a ticked path with glob characters commits other files": `[id].tsx`, `i.tsx` and `d.tsx` changed, and only `[id].tsx` ticked. The commit holds only `[id].tsx`.
7. "an owner commit on the base branch or a detached HEAD commits".
8. "an owner commit takes a path outside the work tree".
9. "head and ahead show on the base branch or a detached HEAD".
10. "filtered names more than PLACE_FILES_CAP paths".

## Files

New: `runner/github/commit.ts`, `runner/github/commit.test.ts`. Changed: `runner/thread/changes.ts`, `runner/thread/host.ts`, `runner/core/core.ts`, `runner/github/git.ts`, `runner/thread/changes.test.ts`, `runner/core/core.test.ts`.

## Dependencies

Issue 01. The export of `SAFE_CONFIG` and `NO_TRACE` from `runner/github/git.ts`.
