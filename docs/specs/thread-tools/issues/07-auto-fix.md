# Auto-fix of a failed check

Status: built in PR 571.

Wave 4. Spec: [tools for threads](../spec.md), sections 5.9, 5.11 and 5.12. The owner's pick: section 7.4.

## What

1. The `settings` table of the runner (one row, `auto_fix` default 0), with Drizzle and a migration.
2. `GET /v1/settings` and `PATCH /v1/settings` on the socket, in the schema of issue 01. A new `pull_requests` row takes `autoFix` from this setting.
3. The `pr.fix` command and the `pr.watch` tool turn auto-fix on or off for one pull request.
4. The fix notice: when a check fails on a pull request with auto-fix on, the watch sends a `message.send` with `from: { kind: "watch", repository, number }` and the command id `fix:<pr>:<head sha>:<check>`. It stops after 3 tries in a row. A run where each check passes sets the count to 0. The summary carries `fixer`, `tries` and `triesLimit`.
5. The switch on each pull request card in the panel. "Stop the fix" sends `pr.fix` with `on: false`, then `turn.cancel`.
6. The switch "Fix failed checks of new pull requests" in Settings. It reads and writes the runner settings path. `chat/client/runner-settings.ts` reads the path when the runner gives it, so "Needs a newer runner" goes away for this field only.

## What the build changed

- One notice for each head commit, not one for each failed check. The notice names each failed check, and its command id is a v5 UUID (`causeId`) of `fix:<repository>#<number>:<head sha>:<first failed check>`. So two failed checks on one commit cost one try and one turn. The row keeps the head of the last notice in a new `fix_head` column (store version 6: main took version 5 for the attachment store while this build ran).
- The watch sends the notice first and then counts the try. A crash between the two sends the same command id again, and the receipt of the first send answers it.
- One fixer for one pull request (gap 22 of the plan). Auto-fix on in one thread turns it off in the other rows of that pull request. A new row takes the default of Settings only when no other thread fixes that pull request.
- Auto-fix on, from off, sets the tries to 0, so the owner gets 3 new tries.
- `triesLimit` is 3 while auto-fix is on, else null. `fixer` is `agent` while auto-fix is on and the head is the head of the last notice.
- No notice goes to an archived thread.
- `pr.fix` was not in `commandSchema` yet, so this build adds it there. `runner/thread/host.ts` takes `pr.fix` with `pr.ready` and `pr.merge` (2 lines).
- The migration writes the one settings row, so a read never finds none.
- One more test: "two threads fix one pull request" (gap 22), in `runner/store/store.test.ts`.

## Why

The owner wants the option and a toggle, with auto-fix off by default. Each fix is a turn that the owner did not start, so it stays opt-in, as Claude Code desktop does. The default lives on the runner, so it holds for a pull request that a tool opens while no window is open.

## Acceptance check

- With the fake `gh`, a failed check on a pull request with auto-fix on starts one fix turn. A second read of the same failure on the same commit starts none.
- After 3 failed tries the watch sends no notice, and the panel shows "Try 3 of 3".
- The Settings switch survives a restart of the runner.
- `bun preflight` passes.

## Tests

1. "one failed check on one commit starts two fix turns"
2. "the watch fixes a fourth time after three failed tries"
3. "a new pull request ignores the default of Settings"

## Files

Changed: `runner/store/schema.ts`, a new migration, `runner/server/server.ts` (the settings path), `runner/watch/`, `runner/tools/pr.ts`, `chat/client/runner-settings.ts`, `web/src/components/thread/thread-panel.tsx` (the switch), `web/src/routes/settings.tsx` or `web/src/components/mac-settings.tsx` (the default switch).

The other build of the Mac app works on `thread-panel.tsx` now. Start the panel part after its panel work lands. Issue 06 also changes the panel, so land 06 and 07 one after the other.

## Dependencies

Issue 04 (the watch). Issue 05 (the `pr` tools and `pr.check_log`).
