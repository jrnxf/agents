# Merge and merge when green

Status: built in PR 543.

Wave 4. Spec: [tools for threads](../spec.md), sections 5.4 and 5.9, rule 6, and section 6, item 5. The owner's pick: section 7.3.

## What

1. The `pr.merge` tool, with `when` of `now` or `green`. Plan mode refuses the tool. In modes that allow changes, its handler asks the owner through the approval path of the runner, for each driver (Claude, Codex and ACP), so each call becomes an `approval` with `pullRequest` filled. On yes, the runner merges or sets merge when green. The handler is the only gate. Claude’s `always_ask` can ask twice or block the call in `dontAsk`. The tool carries `destructiveHint`.
2. The commands `pr.merge` and `pr.ready` from the app. The runner checks that the thread holds the `pull_requests` row, runs `gh` and reads again. A merge checks the head commit on the card against a fresh read and passes `--match-head-commit`.
3. Merge when green: `gh pr merge <n> --auto --<method>` first. The runner stores the approved head for GitHub auto-merge across restarts. When the watch sees a different head, it disables auto-merge and tells the thread. When GitHub refuses (auto-merge is off for the repository, or the pull request is in clean status), refuse without checks and suggest merging now. With checks, hold the runner’s mark in memory for that thread, repository, number and head commit. A restart forgets it. The watch merges when the rollup of checks is green. `when: off` takes back either one.
4. The merge method: the first that the repository allows, in the order squash, merge, rebase.
5. The panel: "Merge #n", "Merge when green", "Merges when green" and "Ready for review" turn on and send the commands. The card says "Merges when green on this Mac" when the runner's mark is set.

## Why

The panel shows merge buttons that do nothing today. The owner picked GitHub auto-merge with the runner as the fallback, so the button works in each repository. The owner merges: the handler always asks (rule 6).

## Acceptance check

- One real run on a test repository: the agent opens a pull request, the owner presses "Merge when green" in the panel, and the pull request merges after its checks pass. Record the run for a replay.
- On a repository with auto-merge off, "Merge when green" shows "Merges when green on this Mac", and the watch merges.
- `pr.merge` gives an approval card in `bypassPermissions` mode.
- `bun preflight` passes.

## Tests

1. "pr.merge runs with no approval in bypassPermissions mode"
2. "merge when green on a repository with auto-merge off does nothing"
3. "a restart forgets the runner's merge when green mark"
4. "a Codex call to pr.merge merges with no approval" moves to more drivers issue 06. Only the Claude driver exists here.

## Files

Changed: `runner/tools/pr.ts`, `runner/watch/`, `runner/core/core.ts` (the commands), `web/src/components/thread/thread-panel.tsx` (the buttons), `chat/client/` (the command senders).

The panel work landed before this issue. The private scratch repository had no pull request checks. GitHub merged on approval. The fake `gh` covers the wait for green checks and the restart.

## Dependencies

Issue 05 (the pull request tools).
