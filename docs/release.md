# Release check

Run these steps in order before each release of the app. A merge to `main` deploys no part of the app: this repository holds the app and no agents. The one thing that deploys from `main` is the relay Worker in `relay/`. Cloudflare Workers Builds deploys it, once the owner connects it. CI runs `bun run check` on each pull request and on `main` (`.github/workflows/check.yml`). A host gets a new version when its project updates `@jrnxf/agents`. See "Update" in `docs/host.md`.

## Before the merge

1. Run `bun run check`. It must pass with no warning (criterion 28). It runs typecheck, lint, format check, `bun test`, the pack check (`bun run pack:check`) and the Playwright tests. The pack check packs the app, installs the tarball into a copy of each example project, and runs the type check, the tests and `agents check` of each copy. It needs the network for `bun install`, or a warm Bun cache, and Postgres 17. It takes about 3 to 4 minutes.
2. Run `bun run test:live`. It calls the real model and costs tokens. It needs these credentials in the environment:
   - `CLAUDE_CODE_OAUTH_TOKEN` for the plan-pool tests. With none, those tests use the stored login of the machine.
   - `ANTHROPIC_API_KEY` for the API-pool tests.

   Run one file with `bun run test:live <part of the name>`, for example `bun run test:live steer`. Run all files before a release. Also run it before a change of the Agent SDK version.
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

5. Wait for the Check workflow on the merge commit. It must pass.
6. In a project that runs on a host, update `@jrnxf/agents` to the merge commit and deploy it. Open the UI on the host. Check that the Agents list shows and that no run is stuck.

## The 7-day digest check

Criterion 27: on the host, the digest runs for 7 days in a row with no manual action. A first release waits for this check. The host runs the owner's project, which holds the digest agent of [examples/daily-digest](../examples/daily-digest).

1. Set the feed list. In the web UI, open `daily-digest`, then the Store tab, then Add key. Name it `feeds`, add one URL per item and save. The row shows the list and its new time. Or, on the host in the folder of the project, run `./node_modules/.bin/agents store set daily-digest feeds '["https://example.com/feed.xml"]'` as the account, with the service environment from `--env-file`, as in step 7 of the install in `docs/host.md`. Check it with `./node_modules/.bin/agents store get daily-digest feeds` in the same way.
2. Set the mail variables (`SMTP_*`, `MAIL_FROM`, `MAIL_TO`) and `ANTHROPIC_API_KEY`.
3. Note the start day. The schedule is 07:00 UTC each day.
4. Each day for 7 days, check the run feed of `daily-digest`. Do not start or retry a run by hand.
5. Each day, check that one mail arrived, or that the run says it found no new item.
6. After day 7, the check passes if all 7 slots ran with no manual action. If the service was down at a slot, the run must start late inside the 12-hour catch-up window and say so in its transcript.

A failed day restarts the count. Fix the cause first.

## Version and tag

A fix that needs a release bumps the version in its own pull request. The tag waits for the owner.
