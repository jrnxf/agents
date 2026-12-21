# The pull request tools

Status: built in PR 535. Item 7 is built in PR 532 (the child steps).

Wave 3. Spec: [tools for threads](../spec.md), section 5.5, and section 6, item 6.

## What

1. `pr.open`, `pr.link`, `pr.read`, `pr.check_log` and `pr.update` in `runner/tools/pr.ts`, on the `gh` client of issue 04.
2. `pr.open` pushes the branch of the place with `git push` and the git credentials of the owner, then runs `gh pr create`. It refuses the default branch and a branch with no commit ahead of the base. It links the new pull request with `by: tool` and asks the watch for a read at once.
3. `pr.link` refuses a pull request of another repository than the place.
4. `pr.check_log` returns the last 300 lines of `gh run view --log-failed`.
5. `pr.update` edits the title and the body, and runs `gh pr ready` when `ready` is true.
6. The `pr` path of the tool server lists these tools. A `gh` error comes back as an MCP error result with a plain sentence.
7. The screens show "Opened #421" at the place of the `pr.link` entry in the turn. Built in PR 532 (the build plan moved it to the child steps task).
8. `repository` is a bare string on the wire. The handler checks it against a strict `owner/name` pattern and passes it after `--` to `gh`.

## As built

- Items 1 to 6 and 8 are in `runner/tools/pr.ts`, the `gh` client (`runner/github/client.ts`) and `runner/github/git.ts`. The `pr` tools reach the core through `pulls` of the tool runner.
- `pr.open` links with `by: open` (owner pick 4 of the build plan), not `by: tool`. `pr.link` links with `by: link`.
- `pr.open` pushes `HEAD:refs/heads/<branch>` to `origin`, never with a force. It first checks that `origin` is the repository of the place, fetches the base, and counts the commits ahead.
- `repository` comes from the place, never from the agent. Each text of the agent goes to `gh` after `=` of its flag (`--title=...`), a body through stdin (`--body-file=-`), and a branch only after the strict branch pattern. `--repo` names `github.com`, so `GH_HOST` does not move a call.
- A `gh` or git error comes back as a sentence of the runner, never the output of `gh` or git: a remote URL in that output can hold a token.
- `pr.open`, `pr.link` and `pr.update` change something, so the narrowest mode refuses them, as the `thread` tools do. `pr.read` and `pr.check_log` only read.
- `pr.check_log` reads the job of the failed check run (`gh run view --job=<id> --log-failed`). GitHub gives that log only after the whole run ends, and the tool says so.
- The real run is the recording `tests/fixtures/sdk/pr-tools.jsonl` (`scripts/record-sdk.ts pr-tools`), on a private scratch repository.

## Why

An agent must open and read the pull request of its work through the runner, so the link lands on the thread at once and the watch reads it. The tools follow the names and inputs of T3 Code and Claude Code desktop.

## Acceptance check

- One real run on a test repository opens a draft pull request with `pr.open`, reads it with `pr.read` and marks it ready with `pr.update`. The panel shows it within 60s. Record the run for a replay.
- `pr.open` on the default branch returns the sentence that tells the agent to make a branch.
- `bun preflight` passes.

## Tests

1. "pr.open on the default branch pushes to it"
2. "pr.link takes a pull request of another repository"

## Files

New: `runner/tools/pr.ts`, `runner/github/git.ts`. Changed: `runner/tools/index.ts` (the list of the `pr` path), `runner/tools/tool.ts`, `runner/core/core.ts`, `runner/github/client.ts`, `runner/github/limited.ts`. "Opened #421" in `chat/client/thread-turns.ts` is in PR 532.

## Dependencies

Issue 02 (the tool server). Issue 04 (the `gh` client and the table).
