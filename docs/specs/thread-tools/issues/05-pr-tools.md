# The pull request tools

Status: open.

Wave 3. Spec: [tools for threads](../spec.md), section 5.5, and section 6, item 6.

## What

1. `pr.open`, `pr.link`, `pr.read`, `pr.check_log` and `pr.update` in `runner/tools/pr.ts`, on the `gh` client of issue 04.
2. `pr.open` pushes the branch of the place with `git push` and the git credentials of the owner, then runs `gh pr create`. It refuses the default branch and a branch with no commit ahead of the base. It links the new pull request with `by: tool` and asks the watch for a read at once.
3. `pr.link` refuses a pull request of another repository than the place.
4. `pr.check_log` returns the last 300 lines of `gh run view --log-failed`.
5. `pr.update` edits the title and the body, and runs `gh pr ready` when `ready` is true.
6. The `pr` path of the tool server lists these tools. A `gh` error comes back as an MCP error result with a plain sentence.
7. The screens show "Opened #421" at the place of the `pr.link` entry in the turn.
8. `repository` is a bare string on the wire. The handler checks it against a strict `owner/name` pattern and passes it after `--` to `gh`.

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

New: `runner/tools/pr.ts`. Changed: `runner/mcp/server.ts` (the list of the `pr` path), `chat/client/thread-turns.ts` for "Opened #421".

## Dependencies

Issue 02 (the tool server). Issue 04 (the `gh` client and the table).
