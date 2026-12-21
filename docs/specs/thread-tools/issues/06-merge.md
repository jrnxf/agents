# Merge and merge when green

Status: open.

Wave 4. Spec: [tools for threads](../spec.md), sections 5.4 and 5.9, rule 6, and section 6, item 5. The owner's pick: section 7.3.

## What

1. The `pr.merge` tool, with `when` of `now` or `green`. Its handler asks the owner through the approval path of the runner, for each driver (Claude, Codex and ACP), so each call becomes an `approval` with `pullRequest` filled. On yes, the runner merges or sets merge when green. The Claude config also gives it `always_ask` (`tools: [{ name: "merge", permission_policy: "always_ask" }]` on the `pr` server) as a second guard.
2. The commands `pr.merge` and `pr.ready` from the app. The runner runs `gh` and the watch reads again.
3. Merge when green: `gh pr merge <n> --auto --<method>` first. When GitHub refuses (auto-merge is off for the repository, or the pull request is in clean status), set the runner's mark in the `pull_requests` row. The watch merges when the rollup of checks is green. `when: off` takes back either one.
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
4. "a Codex call to pr.merge merges with no approval"

## Files

Changed: `runner/tools/pr.ts`, `runner/watch/`, `runner/core/core.ts` (the commands), `web/src/components/thread/thread-panel.tsx` (the buttons), `chat/client/` (the command senders).

The other build of the Mac app works on `thread-panel.tsx` now. Start this issue after its panel work lands.

## Dependencies

Issue 05 (the pull request tools).
