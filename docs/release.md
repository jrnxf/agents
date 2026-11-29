# Release check

Run these steps in order before each release. A merge to `main` deploys itself, once `bun run check` passes on the merged commit in CI (`.github/workflows/deploy.yml`). Never deploy a branch that is not merged.

## Before the merge

1. Run `bun run check`. It must pass with no warning (criterion 28). It runs typecheck, lint, format check, `bun test` and the Playwright tests. It takes about 3 to 4 minutes.
2. Run `bun run test:live`. It calls the real model and costs tokens. It needs these credentials in the environment:
   - `CLAUDE_CODE_OAUTH_TOKEN` for the plan-pool tests. With none, those tests use the stored login of the machine.
   - `ANTHROPIC_API_KEY` for the API-pool tests, such as the digest. The digest test skips with no key. Do not release on a skipped digest test.

   Run one file with `bun run test:live <part of the name>`, for example `bun run test:live digest`. Run all files before a release. Also run it before a change of the Agent SDK version.
3. Do the phone check (criterion 22). Use an iPhone with iOS 16.4 or later, and the UI on its Home Screen.
   1. Open `PUBLIC_ORIGIN` on the phone over the private network. Check that the browser trusts the certificate.
   2. Add the UI to the Home Screen. Open it from there.
   3. Turn on notifications with the button in the UI.
   4. Start a run that needs an approval.
   5. Check that a notification arrives in 10 seconds or less.
   6. Tap it. Check that the approval screen of that run opens.
   7. Tap Approve. Check that the run continues.

   If step 5 fails, the fallback is Pushover (spec 5.12 and risk R12). Stop the release and tell the owner.
4. Merge the pull request into `main`.

## After the merge

5. Wait for the workflow run on the merge commit. Both jobs must pass. The second job moves `deploy`, and the host installs it a few minutes later. See "Update" in `docs/host.md`.
6. Open the UI on the host. Check that the Agents list shows and that no run is stuck.

## The 7-day digest check

Criterion 27: on the host, the digest runs for 7 days in a row with no manual action. A first release waits for this check.

1. Set the feed list. In the web UI, open `daily-digest`, then the Store tab, then Add key. Name it `feeds`, add one URL per item and save. The row shows the list and its new time. Or, on the host with the service environment loaded, run `bun run store set daily-digest feeds '["https://example.com/feed.xml"]'`, and check it with `bun run store get daily-digest feeds`.
2. Set the mail variables (`SMTP_*`, `MAIL_FROM`, `MAIL_TO`) and `ANTHROPIC_API_KEY`.
3. Note the start day. The schedule is 07:00 UTC each day.
4. Each day for 7 days, check the run feed of `daily-digest`. Do not start or retry a run by hand.
5. Each day, check that one mail arrived, or that the run says it found no new item.
6. After day 7, the check passes if all 7 slots ran with no manual action. If the service was down at a slot, the run must start late inside the 12-hour catch-up window and say so in its transcript.

A failed day restarts the count. Fix the cause first.

## Version and tag

A fix that needs a release bumps the version in its own pull request. The tag waits for the owner.
