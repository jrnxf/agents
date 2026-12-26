# A committed file in a closed folder shows as uncommitted

Status: the branch view part is fixed. The new mark of the uncommitted view waits for the owner. Found in the security re-check of PR 826 (fix round 1), and left by its round 3 on purpose, because the fix is outside that round.

## The fix and the measure

The cause is confirmed. Before the fix, `readChanges` gave the branch row `uncommitted: true` for a committed new file and for a committed change in a folder at mode 644 or 000: 4 of 4 closed-folder tests failed with the right expectation. The row of the uncommitted view came from `uncountUnsearchable`, which turns the deleted row of git into an uncounted row.

`uncountUnsearchable` now marks each row it makes (`unsearched`, not on the wire). A branch row whose uncommitted row has that mark gets no `uncommitted` mark. The 4 tests pass.

The mark is unknown for such a row, not absent. So a file that was committed, edited again and then closed also shows no grey dot. The runner cannot tell the two cases apart, because git cannot read the folder. The same new field can carry a third state ("not known") when it lands.

Left for the owner: the mark of the uncommitted view ("folder not readable"). It needs a new field on `PlaceFile` in `chat/protocol/session.ts`, and the protocol changes only with the owner's grant. Until then, the uncommitted view keeps its "not counted" row for the file.

Comparable products: no data. Nobody measured what other git clients show for a path in a folder that git cannot search.

Spec: [the screens of a thread](../spec.md), section 5.7. In the branch view, a grey dot marks a file that is not committed.

## What happens

1. An agent commits a new file in a folder, such as `sub/evil.sh`.
2. The agent sets the folder to mode 644 or 000.
3. The uncommitted view lists the file as "not counted". That is wrong, because the change is committed.
4. After PR 826, the branch view lists the file too, from a diff of two commits (`runner/thread/changes.ts:1141-1148`). The branch view marks a row as not committed when the uncommitted view has the same path (`runner/thread/changes.ts:1299-1312`). So the branch row also gets the grey "not committed" dot.

The owner sees "not committed" for a file that a push will send.

## A likely cause (read, not measured)

The uncommitted view compares the work tree with `HEAD`. Git cannot search the closed folder, so it lists the committed file as deleted. The runner then turns a deleted row in a folder that it cannot search into an uncounted row with no `deleted` mark. So the row comes from the closed folder, not from a change.

## What to do

1. Confirm the cause with the steps above.
2. Pick a mark that tells the owner the truth, such as "folder not readable", for a row that the runner cannot compare. Keep the row: a commit can change the file. Do not show "not committed" for it in the branch view.
3. Say in the pull request what comparable products show for a path that git cannot read, or say that no data exists.

## Acceptance check

- With the steps above, the branch view shows the file with no "not committed" dot.
- The uncommitted view does not say the file has an uncommitted change. It still shows a row for the closed folder, with the new mark.

## Tests

One runner test, bug name "a committed file in a closed folder gets the not committed mark". It skips as root, as the other closed-folder tests do.

## Dependencies

PR 826 (merged) added the commit diff of the branch view. Thread screens issue 21 hides "Open in the editor" on the same rows. If this issue lands first, that issue can use the new mark. PR 850 (merged) changed `uncountUnsearchable` and `readDiff` in `runner/thread/changes.ts`. It also added the `unreadable` mark ("name not readable") to `PlaceFile` (`chat/protocol/session.ts`) and to the `FileRow` row of `web/src/components/thread/thread-panel.tsx`. The new mark of this issue needs a field name other than `unreadable`. PR 859 (merged) changed `noFilters` in the same file. Each one that lands later rebases on the ones before it.

<!--
Sources of each fact:
- The uncommitted view shows the committed file in a closed folder (mode 644 or 000) as "not counted", and that is wrong: measured by the PR 826 re-check (fix round 1).
- Round 3 left it, and the branch row also gets the uncommitted mark: the PR 826 round 3 writer's note (b), on head fb40ec87 (writer's report, method not given: unknown whether measured or read).
- The branch row gets uncommitted when the uncommitted view has the path: read, runner/thread/changes.ts:1299-1312 on origin/main 195be5f48.
- The branch view adds committed paths from a diff of two commits: read, runner/thread/changes.ts:1141-1148 on origin/main 195be5f48.
- A deleted row in a folder the runner cannot search becomes uncounted with no deleted mark: read, uncountUnsearchable at runner/thread/changes.ts:1194-1228 on origin/main 195be5f48.
- That git lists the committed file as deleted in the closed folder: not measured (the likely cause).
- The grey dot marks a file that is not committed: read, docs/specs/thread-screens/spec.md:293 on origin/main 16bfeec55.
- The closed-folder tests skip as root: read, runner/thread/changes.test.ts:226-256 (skipIf at :230) on origin/main 195be5f48.
-->
