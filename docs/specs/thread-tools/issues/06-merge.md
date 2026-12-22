# Merge and merge when green

Status: built in PR 543.

Wave 4. Spec: [tools for threads](../spec.md), sections 5.4 and 5.9, rule 6, and section 6, item 5. The owner's pick: section 7.3.

## What

1. The `pr.merge` tool, with `when` of `now` or `green`. Plan mode refuses the tool. In modes that allow changes, its handler asks the owner through the approval path of the runner, for each driver (Claude, Codex and ACP), so each call becomes an `approval` with `pullRequest` filled. On yes, the runner merges or sets merge when green. The handler is the only gate. Claude’s `always_ask` can ask twice or block the call in `dontAsk`. The tool carries `destructiveHint`.
2. The commands `pr.merge` and `pr.ready` from the app. The runner checks that the thread holds the `pull_requests` row, runs `gh` and reads again. A merge checks the head commit on the card against a fresh read and passes `--match-head-commit`.
3. Merge when green: the runner sets its own mark in the `pull_requests` row (`merge_mark` and `approved_head`, store version 4), on the head commit of the card. It never turns on GitHub auto-merge: a push with the owner's credentials does not turn it off, so GitHub can merge a commit that the owner did not approve (rule 6). A restart keeps the mark. The watch merges with `--match-head-commit <approved head>` when the head is the approved head, the merge state is clean and the whole rollup of checks is green. When the head moves, the watch clears the mark and tells the thread in one line. A pull request with no checks gets a refusal that says to merge now. `when: off` clears the mark, and turns off GitHub auto-merge when it is on already.
4. The merge method: the first that the repository allows, in the order squash, merge, rebase.
5. The panel: "Merge #n", "Merge when green", "Merges when green" and "Ready for review" turn on and send the commands. The card always says "Merges when green on this Mac" while the runner's mark is set. The approval card says that the Mac merges this commit when its checks pass, and that a later push cancels it.

## Why

The panel shows merge buttons that do nothing today. The owner picked GitHub auto-merge with the runner as the fallback, so the button works in each repository. PR 543 changed this for rule 6: GitHub auto-merge can merge a later push, so the runner merges only the approved commit (spec section 7.3). The owner merges: the handler always asks (rule 6).

## Acceptance check

- One real run on a test repository: the agent opens a pull request, the owner presses "Merge when green" in the panel, and the pull request merges after its checks pass. Record the run for a replay.
- "Merge when green" shows "Merges when green on this Mac", and the watch merges the approved head after its checks pass, also after a restart of the runner.
- A push after the approval clears the mark: nothing merges, and the thread gets one line.
- `pr.merge` gives an approval card in `bypassPermissions` mode.
- `bun preflight` passes.

## Tests

1. "pr.merge runs with no approval in bypassPermissions mode"
2. "merge when green does nothing after the checks pass" (first named "merge when green on a repository with auto-merge off does nothing": each repository now takes the runner's path)
3. "a restart forgets the runner's merge when green mark"
4. "a Codex call to pr.merge merges with no approval" moves to more drivers issue 06. Only the Claude driver exists here.
5. "merge when green merges a head pushed after the owner approved"

## Files

Changed: `runner/tools/pr.ts`, `runner/watch/`, `runner/core/core.ts` (the commands), `web/src/components/thread/thread-panel.tsx` (the buttons), `chat/client/` (the command senders).

The panel work landed before this issue. The private scratch repository had no pull request checks, and the run took the earlier GitHub auto-merge path. The fake `gh` covers the wait for green checks, the restart and a push after the approval.

## Dependencies

Issue 05 (the pull request tools).
