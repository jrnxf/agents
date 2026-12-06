# Release check

Run these steps in order before each release of the app. A merge to `main` deploys no part of the app: this repository holds the app and no agents. The one thing that deploys from `main` is the relay Worker in `relay/`. Cloudflare Workers Builds deploys it, once the owner connects it. CI runs `bun run check` on each pull request and on `main` (`.github/workflows/check.yml`). A host gets a new version when its project updates `@jrnxf/agents`. See "Update" in `docs/host.md`.

## Before the merge

1. Run `bun run check`. It must pass with no warning (criteria 28 and 68). It runs typecheck, lint, format check, `bun test` (with the tests of `relay/`), the pack check (`bun run pack:check`) and the Playwright tests. The pack check packs the app, installs the tarball into a copy of each example project, and runs the type check, the tests and `agents check` of each copy. It needs the network for `bun install`, or a warm Bun cache, and Postgres 17. It takes about 3 to 4 minutes.
2. Run `bun run test:sandbox` on a Linux machine with rootless Podman (criterion 49 of the [coding agent spec](specs/m4-coding-agent.md)). `bun run check` does not run it. It needs the sandbox image and the proxy image, as steps 5 to 7 of "The sandbox" in `docs/host.md` show, and HTTPS to `registry.npmjs.org`. It pulls nothing. Its sweeper test starts a Postgres, and skips when `initdb` is not on `PATH`. Each test that runs must pass with no warning.
3. Run `bun run test:live`. It calls the real model and costs tokens. It needs these credentials in the environment:
   - `CLAUDE_CODE_OAUTH_TOKEN` for the plan-pool tests. With none, those tests use the stored login of the machine.
   - `AGENTS_LIVE_PLAN_TOKEN_FILE` for the sandbox tests (`bun run test:live sandbox`) and the coding test (`bun run test:live coding`): the path of a file that holds the plan token. The test reads the file itself, so the token is not on the command line. With no such file, these tests use `CLAUDE_CODE_OAUTH_TOKEN`, and with neither they skip.
   - `ANTHROPIC_API_KEY` for the API-pool tests.

   Run one file with `bun run test:live <part of the name>`, for example `bun run test:live steer`. Run all files before a release. Also run it before a change of the Agent SDK version.

   The two checks of the coding agent need rootless Podman and the sandbox image, as step 2 does:
   - `bun run test:live sandbox` runs `claude` in a real sandbox, with a local bare repository in place of GitHub. Its memory check also needs the volume `agents-run-bench-golden-babel`, and skips without it.
   - `bun run test:live coding` clones a real repository through the GitHub App and opens a real pull request. It needs `AGENTS_LIVE_GITHUB_APP_ID` (the id of the App), `AGENTS_LIVE_GITHUB_APP_KEY_FILE` (the path of the PEM file of its key) and `AGENTS_LIVE_REPOSITORY` (a scratch repository with the App, as `owner/name`). It skips without one of them. At its end it closes the pull request and deletes its branch.
4. Do the phone check (criterion 22). Use an iPhone with iOS 16.4 or later, and the UI on its Home Screen.
   1. Open `PUBLIC_ORIGIN` on the phone over the private network. Check that the browser trusts the certificate.
   2. Add the UI to the Home Screen. Open it from there.
   3. Turn on notifications with the button in the UI.
   4. Start a run that needs an approval.
   5. Check that a notification arrives in 10 seconds or less.
   6. Tap it. Check that the approval screen of that run opens.
   7. Tap Approve. Check that the run continues.

   If step 5 fails, the fallback is Pushover (spec 5.12 and risk R12). Stop the release and tell the owner.
5. Merge the pull request into `main`.

## After the merge

6. Wait for the Check workflow on the merge commit. It must pass. If the release changes `relay/`, check that the Cloudflare build of `agents-relay` passed.
7. When the merge changed `version` in `package.json`, the pass of Check starts the Release workflow. It tags the merge commit and publishes the release, as "Version and tag" shows. Check its run: `gh run list --workflow release.yml --limit 3` lists it with the merge commit, and `gh run watch <run id>` follows it. It must pass, and `git ls-remote --tags origin v<version>` must show the tag. The tag is on the merge commit, or on a later commit of `main` when GitHub cancelled the Check of the merge commit (see step 3 of "Version and tag").
8. In a project that runs on a host, update `@jrnxf/agents` to the merge commit and deploy it. The deploy must run `agents sandbox ensure` as the account of the service after the install and before the restart (step 5 of "The sandbox" in `docs/host.md`). It builds the sandbox image when the version of the Agent SDK or a file of `sandbox/` changed, and pulls a new proxy image, and does nothing otherwise. A run of an agent with a workspace fails at its start when the image does not fit the service. Open the UI on the host. Check that the Agents list shows and that no run is stuck.

## A change of the Agent SDK or of Bun

The sandbox image holds its own `claude` and its own Bun. Do these steps in the pull request that changes either version.

1. After a bump of `@anthropic-ai/claude-agent-sdk`, read the `version` in the `manifest.json` of the new SDK. That is the version of its bundled `claude`. When it changed, the service refuses each image that holds the old `claude`.
2. Build the image again and check it. In this repository, run `bun platform/cli.ts sandbox ensure` as the account that runs the sandbox tests. It builds a new image when the `claude` version changed, and checks its labels.
3. Read the label `agents.claude` of the new image, as step 6 of "The sandbox" in `docs/host.md` shows. It must equal the version of step 1.
4. Run `bun run test:sandbox` and the two live checks of the coding agent (steps 2 and 3 of "Before the merge").
5. After a bump of Bun in `package.json`, also change `BUN_VERSION` and `BUN_SHA256` in `sandbox/Containerfile`. `BUN_VERSION` is in two stages of that file. Take the checksum from the release page of that Bun version. No check finds a Bun version in the image that differs from `package.json`.

## The 7-day digest check

Criterion 27: on the host, the digest runs for 7 days in a row with no manual action. A first release waits for this check. The host runs the owner's project, which holds the digest agent of [examples/daily-digest](../examples/daily-digest).

1. Set the feed list. In the web UI, open `daily-digest`, then the Store tab, then Add key. Name it `feeds`, add one URL per item and save. The row shows the list and its new time. Or, on the host in the folder of the project, run `./node_modules/.bin/agents store set daily-digest feeds '["https://example.com/feed.xml"]'` as the account, with the service environment from `--env-file`, as in step 7 of the install in `docs/host.md`. Check it with `./node_modules/.bin/agents store get daily-digest feeds` in the same way.
2. Set the mail variables (`SMTP_*`, `MAIL_FROM`, `MAIL_TO`) and `ANTHROPIC_API_KEY`.
3. Note the start day. The schedule is 07:00 UTC each day.
4. Each day for 7 days, check the run feed of `daily-digest`. Do not start or retry a run by hand.
5. Each day, check that one mail arrived, or that the run says it found no new item.
6. After day 7, the check passes if all 7 slots ran with no manual action. If the service was down at a slot, the run must start late inside the 12-hour catch-up window and say so in its transcript.

A failed day restarts the count. Fix the cause first.

## The event watcher checks

Run these checks on the host after the relay setup and the GitHub App setup of `docs/host.md`. Run a check again after a change of the part that it covers. Use a scratch repository that has the GitHub App and a check that you can break.

### The public path check

1. From outside the private network, run the public path check, as "Check the path" in `docs/host.md` shows. It must show no `FAIL` line (criterion 50).
2. If a path outside the route of the relay answers 404, find the server that sent it. No answer may come from the service (criterion 51).
3. Check that the router and the host have no port forward and no tunnel to the host (criterion 51).
4. Do this step by hand, because the script of step 1 proves no part of criterion 52. Break the check of the scratch repository. In the GitHub App, read the time of the delivery. In the UI, read the start time of the run. The run must start 30s or less after the delivery, and only one run must start (criterion 52).

### The delivery check

1. Run the delivery check, as "Check the path" in `docs/host.md` shows. Each delivery after the relay setup must show OK.
2. Redeliver the delivery of a run, as "Redeliver events" in `docs/host.md` shows. No second run may start (criterion 54).
3. Run a failed job of the scratch repository again. Check if GitHub sends a new `check_suite` delivery, and record the result in the event watcher spec.

### The stopped service check

1. Stop the service.
2. Make 3 check suites fail on the scratch repository.
3. Start the service inside the keep time of the queue.
4. Check that 3 runs start with no other action (criterion 55).

### The GitHub credential check

Run the GitHub credential check of the event watcher spec (section 2.1), a one-time script kept outside this repository, with an installation token of the App. The read of a repository without the App must fail (criterion 62). Do not turn on its write probe.

### The host trial

1. Break the check of the scratch repository with one commit.
2. Check that the phone gets one notification in 5m or less.
3. Check that the diagnosis names the commit that broke the check.
4. Make the check pass again.
5. Do steps 1 to 4 three times. All 3 tries must pass (criterion 67).

## Version and tag

A release is a version tag on `main`, a GitHub release that carries the packed app as a `.tgz` file, and the same file on npm as `@jrnxf/agents`. Each project installs the app from npm. The Release workflow (`.github/workflows/release.yml`) makes the tag, makes the release and publishes it. No person runs a git command for a release: the merge of a version pull request is the release.

1. Bump `version` in `package.json` and in `examples/*/package.json` in its own pull request. Before 0.1.0, the version is `0.1.0-pre.<n>`, one more than the last release.
2. Merge it. The merge is the owner's word to release.
3. The Check workflow runs on the merge commit. When it passes, it starts the Release workflow. Its `tag` job reads `version` in `package.json` at the commit that Check tested:
   - When the tag `v<version>` exists, it does nothing. So a merge that does not change the version releases nothing.
   - When the version is not above the newest `v*` tag, the run fails. So the revert of a version pull request never tags an old version. Bump the version above the newest tag in a new pull request. One case passes with a warning: a late run for a commit before the newest tag. A later merge released a higher version, so this version gets no release.
   - Otherwise it makes the annotated tag `v<version>` on that commit, not on the head of `main`. A second merge can move `main` before the run starts.

   A tag that a workflow pushes starts no other workflow, so the same run publishes it. If Check fails or GitHub cancels it, no tag is made. GitHub keeps one waiting Check run on `main`, so a second quick merge cancels the waiting Check of the first. The next pass of Check on `main` tags its own commit if the version still has no tag. Watch the run with `gh run list --workflow release.yml --limit 3` and `gh run watch <run id>`, or in the Actions tab.
4. The `release` job then does these steps, and stops at the first that fails. A tag pushed by hand (`git push origin v0.1.0-pre.7`) also starts it, with the same steps.
   1. It refuses a tag that is not on `main`, or whose `package.json` version is not the tag without its `v`.
   2. It packs the tag with `bun install --frozen-lockfile` and `bun pm pack`. The pack builds the console and the type declarations.
   3. It makes the GitHub release with the `.tgz` file. A version with a `-`, such as `0.1.0-pre.7`, is marked as a pre-release.
   4. It publishes the same file to npm with the tag `next`, then moves `latest` to it. npm needs a `--tag` for a pre-release version. `latest` only moves up: when npm already has a higher version as `latest`, `latest` stays, and `next` goes back to it. After two quick version merges, the older version can publish last. One publish runs at a time over all tags. GitHub keeps one waiting publish: a third that queues cancels the waiting one, and that tag then needs a manual run.

   The publish uses npm trusted publishing, so no npm token is stored. When the run packed the file, npm adds a provenance statement that links the version to the run.

5. Edit the notes of the release to say what changed for a user.
6. Check npm. `npm view @jrnxf/agents dist-tags` must show the new version for `latest` and `next`.
7. In each project, run `bun add --exact @jrnxf/agents@0.1.0-pre.7`, run its checks, and commit `package.json` and `bun.lock`.

Never replace the file of a release. npm never takes a version number twice, and a project keeps the hash of the file in `bun.lock`. A fix is a new version.

### Run a release again

Run the workflow by hand for a tag that exists, for example after a failed publish. A failed run after Check can also run again from the Actions tab ("Re-run failed jobs"): it keeps the tag that its `tag` job made. "Re-run all jobs" releases nothing, because its `tag` job then finds the tag. Use the manual run for that case. If the release already has the `.tgz` file, the run publishes that file with no provenance, because this run did not build it. If npm already has the version with the same bytes, it skips the publish and only sets the dist-tags. Do a dry run first. It makes no release and runs `npm publish --dry-run`:

```sh
gh workflow run release.yml -f tag=v0.1.0-pre.7 -f dry_run=true
gh workflow run release.yml -f tag=v0.1.0-pre.7
```

### The npm trusted publisher

The package settings on npmjs.com name this repository, the workflow file `release.yml` and the environment `npm`. They allow `npm publish` and `npm dist-tag`. The `npm` environment of the repository (Settings, then Environments) lets in only a run from `main` or from a `v*` tag, so a workflow changed on another branch cannot publish. A run that Check starts (the `workflow_run` event) has the ref `main`, so the environment lets it in. The repository has no ruleset on tags, so the `GITHUB_TOKEN` of the run can make a tag. A tag ruleset that blocks it stops the automatic release. Releases are immutable (Settings, then General, then Releases), so GitHub never lets a release file change. A new trusted publisher expires if it does not publish within 2 days, so add it shortly before a release. If the trusted publisher fails, the owner can publish the file of the release with their own npm login:

```sh
npm publish https://github.com/jrnxf/agents/releases/download/v0.1.0-pre.7/jrnxf-agents-0.1.0-pre.7.tgz --access public --tag next
npm dist-tag add @jrnxf/agents@0.1.0-pre.7 latest
```
