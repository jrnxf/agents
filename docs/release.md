# Release check

Run these steps in order before each release. A merge to `main` deploys itself, once `bun run check` passes on the merged commit in CI (`.github/workflows/deploy.yml`). Never deploy a branch that is not merged.

## Before the merge

1. Run `bun run check`. It must pass with no warning (criteria 28 and 68). It runs typecheck, lint, format check, `bun test` (with the tests of `relay/`) and the Playwright tests. It takes about 3 to 4 minutes.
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

5. Wait for the workflow run on the merge commit. Both jobs must pass. The second job moves `deploy`, and the host installs it a few minutes later. See "Update" in `docs/host.md`. If the release changes `relay/`, check that the Cloudflare build of `agents-relay` passed.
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

## The event watcher checks

Run these checks on the host after the relay setup and the GitHub App setup of `docs/host.md`. Run a check again after a change of the part that it covers. Use a scratch repository that has the GitHub App and a check that you can break.

### The public path check

1. From outside the private network, run `scripts/checks/m2/c14-public-path.sh`, as "Check the path" in `docs/host.md` shows. It must show no `FAIL` line (criterion 50).
2. If a path outside the route of the relay answers 404, find the server that sent it. No answer may come from the service (criterion 51).
3. Check that the router and the host have no port forward and no tunnel to the host (criterion 51).
4. Do this step by hand, because the script of step 1 proves no part of criterion 52. Break the check of the scratch repository. In the GitHub App, read the time of the delivery. In the UI, read the start time of the run. The run must start 30s or less after the delivery, and only one run must start (criterion 52).

### The delivery check

1. Run `scripts/checks/m2/c17-github-deliveries.sh app`, as "Check the path" in `docs/host.md` shows. Each delivery after the relay setup must show OK.
2. Redeliver the delivery of a run, as "Redeliver events" in `docs/host.md` shows. No second run may start (criterion 54).
3. Run a failed job of the scratch repository again. Check if GitHub sends a new `check_suite` delivery, and record the result in the event watcher spec.

### The stopped service check

1. Stop the service.
2. Make 3 check suites fail on the scratch repository.
3. Start the service inside the keep time of the queue.
4. Check that 3 runs start with no other action (criterion 55).

### The GitHub credential check

Run `scripts/checks/m2/c15-github-credential.sh` with an installation token of the App. The header of the script gives the command. The read of a repository without the App must fail (criterion 62). Do not set `C15_WRITE_PROBE`.

### The host trial

1. Break the check of the scratch repository with one commit.
2. Check that the phone gets one notification in 5m or less.
3. Check that the diagnosis names the commit that broke the check.
4. Make the check pass again.
5. Do steps 1 to 4 three times. All 3 tries must pass (criterion 67).

## Version and tag

A fix that needs a release bumps the version in its own pull request. The tag waits for the owner.
