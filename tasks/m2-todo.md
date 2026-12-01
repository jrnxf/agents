# Task list: the event watcher milestone

Spec: `docs/specs/m2-event-watcher.md`. A bare number in a "Spec:" line, such as "5.3", means its section 5.3. Runbook: `tasks/coordinator.md`. V1 list: `tasks/todo.md`.

Each task: the test first, then the code. Each task ends with its verify command and `bun run check`. "Criteria" are the success criteria of spec section 12. Models and effort come from runbook section 2. Sonnet 5.5 runs at its default effort. Opus 5.5 and Fable 5.2 run at high.

A task changes about five files at most. Each task has a plain name, and a line in `tasks/log.md` names a task by it.

The owner made the picks on 2026-11-30 (spec section 13.1). Each took the recommendation that this list was written for, so no task changed. The Cloudflare tool decision passed its gate, the Cloudflare log check, on 2026-11-30, so the Cloudflare build log task runs. The notify decision passed its gate, the phone task, on 2026-11-30.

## Checks

- [x] **The route check: what the V1 webhook route answers, and what an unsigned request costs (the delivery page risk, the unsigned flood risk)**
  Model: the author of the spec. Needs the owner: no.
  Verify: `bun run scripts/checks/m2/c11-route-answers.ts`. Result in spec section 2.1.
- [x] **The GitHub objects check: what GitHub holds about a check (the other apps events risk, the Cloudflare token risk)**
  Model: the author of the spec. Needs the owner: no. It reads with the GitHub login of the machine.
  Verify: `bash scripts/checks/m2/c12-github-objects.sh OWNER/REPO`. Result in spec section 2.1.
- [x] **The delivery rows check: growth of the table of delivery ids (the long stop risk)**
  Model: the author of the spec. Needs the owner: no.
  Verify: `bun run scripts/checks/m2/c13-delivery-rows.ts`. Result in spec section 2.1.
- [ ] **The public path check: the public path from the internet (the silent puller risk, the unsigned flood risk)**
  Model: `claude-sonnet-5-5` for the record. Needs the owner: the public path of the relay setup and the webhook secret.
  Verify: `HOOK_SECRET=... bash scripts/checks/m2/c14-public-path.sh <url>`, from outside the private network. Criteria 50 and 51. Step 4 of "The public path check" in `docs/release.md` checks criterion 52 by hand.
  State: written, not run.
- [x] **The GitHub credential check: the scope of the GitHub credential (the commit comment risk)**
  Model: `claude-sonnet-5-5` for the record. Needs the owner: the App of the GitHub App setup and one installation token.
  Verify: `bash scripts/checks/m2/c15-github-credential.sh OWNER/REPO OTHER/REPO`, with the token from `scripts/checks/m2/github-app-token.sh install OWNER/REPO`. Criterion 62. It runs before the check tools task.
  State: done on 2026-11-30. One write is open: a commit comment (commit comment permission). The commit comment risk accepts it, and the App token task adds the GET-only client. Result in spec section 2.1.
- [x] **The Cloudflare log check: a read-only Cloudflare token and a build log (the Cloudflare token risk)**
  Model: `claude-sonnet-5-5` for the record. Needs the owner: a token, the account id, one build id.
  Verify: `bash scripts/checks/m2/c16-cloudflare-build-log.sh BUILD_UUID`. Its result decides the Cloudflare tool decision and the Cloudflare build log task.
  State: done on 2026-11-30: 200, 200, 403. The Cloudflare tool decision builds the tool. The paging run: the end of a log is the first page where `truncated` is not true. The token form names the permission "Workers Builds Configuration", Read.
- [ ] **The delivery check: the real deliveries on GitHub (the delivery page risk, the other apps events risk, the re-run risk)**
  Model: `claude-sonnet-5-5` for the record. Needs the owner: the App webhook of the GitHub App setup, and one push to a repository with a Cloudflare check.
  Verify: `bash scripts/checks/m2/c17-github-deliveries.sh app`. Part 2 of it (which events arrive, and from which app) can run before the relay setup: GitHub records a delivery that it could not send. It runs before the agent task.
  State: part 2 done on 2026-11-30. The App gets the `check_suite` events of Cloudflare (the other apps events risk closed), so no repository webhook. Parts 1 and 3 (the status with a live relay, a redelivery) and the re-run risk wait for the relay setup. Result in spec section 2.1.
- [ ] **The triage quality check: a small model on fixture failures (the small model risk, the model assumption, the budget assumption)**
  Model: `claude-sonnet-5-5`. Needs the owner: the go for its cost.
  Verify: the report of the check script: the right answer in N of N fixture failures, the turns and the cost of each run.
  State: not written. It needs the check tools task, the log and diff tools task and the fixtures task.

## Owner tasks

These need an account, a DNS record or the host. No agent does them.

- [x] **Picks: the seven decisions of spec section 13, and corrections to the assumptions of section 14.** Made on 2026-11-30: the recommendation for the first six decisions, the paid plan for the seventh, no correction to the assumptions, and yes to the parallel plan.
- [ ] **The relay setup at Cloudflare.** After the relay Worker task. Create the queue with an HTTP pull consumer, on the paid plan of the paid plan decision. Keep the default keep time of 4 days, or set up to 14 (spec section 9). Deploy the Worker from `main`. Set its secret `WEBHOOK_SECRET_EVENT_WATCHER`. Give it a host name. Make an API token with Queues read and write. Make a user token (My Profile, API Tokens) with one permission, Account, "Workers Builds Configuration", Read, for `CLOUDFLARE_BUILDS_TOKEN`. Put the three `RELAY_*` values in the env of the service. `docs/host.md` (the operator notes task) has the steps.
- [ ] **The GitHub App setup.** Create it with the settings of spec section 5.4. Install it on the repositories. Put `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` in the env of the service.
  State: the App exists (id 5995920) and is installed on all repositories of the owner. The env of the service waits.
- [x] **The phone task.** The V1 phone check passed on 2026-11-30 (see `tasks/todo.md`). The notify decision stands: the diagnosis reaches the owner as a push (the Web Push risk).
- [ ] **The host trial: criterion 67 on the host.** Break a check on a scratch repository, 3 times.

## trigger

- [x] **The receive steps task: the shared receive steps, `eventHeader` and `select`**
  Spec: 5.2, 5.3. Criteria: 59, 60. Model: `claude-sonnet-5-5`. Depends: none.
  Files: `platform/define/triggers.ts`, `platform/triggers/webhook.ts`, `platform/http/routes/hooks.ts`, `platform/triggers/webhook.test.ts`, `tests/fixtures/agents/select-agent.ts`.
  Acceptance:
  - One function takes the agent id, the headers and the raw body, and returns one outcome of the table in spec section 5.2. The route calls it and answers as today for every case that V1 has.
  - `select` runs after the schema and before the claim. `null` gives `ignored`: no run, no delivery row, and a 200 with `{"ignored": true}` from the route.
  - The input of the run is what `select` returned. The trigger detail holds the delivery id and the event name.
  - Every test of `webhook.test.ts` still passes with no change to its assertions.
  Verify: `bun test platform/triggers/webhook.test.ts`.

- [x] **The relay Worker task**
  Spec: 4.3. Criteria: 50, 53. Model: `claude-sonnet-5-5`. Depends: none. Pick: the relay decision.
  Files: `relay/src/index.ts`, `relay/src/index.test.ts`, `relay/wrangler.jsonc`, `platform/tsconfig.json`, `eslint.config.js`.
  Acceptance:
  - The handler is a function of a request and an env with a queue. It follows the six steps of spec section 4.3, with the same 401 and the same time for an agent with and without a secret.
  - A test with a queue in memory covers each row: 404, 415, 413 (declared and counted), 401, 400, 503, 202. The message holds the agent id, the time, the headers of the fixed list and the body as base64.
  - No dependency is added. `wrangler.jsonc` names the queue binding and holds no account id and no host name.
  - `bun run check` runs the tests and the typecheck of `relay/`.
  Verify: `bun test relay`.

- [x] **The config task: config for the relay, the GitHub App and the Cloudflare token**
  Spec: 5.7. Model: `claude-sonnet-5-5`. Depends: none.
  Files: `platform/config.ts`, `platform/config.test.ts`, `.env.example`.
  Acceptance:
  - The three `RELAY_*` values are a group: all or none, as the mail group is today. The same for the two `GITHUB_APP_*` values and the two `CLOUDFLARE_BUILDS_*` values.
  - `RELAY_POLL_SECONDS` is a whole number from 1 to 3600, default 10.
  - A bad value fails at start with the name of the variable and never its value. `.env.example` holds the names and no values.
  Verify: `bun test platform/config.test.ts`.
  State: code done on 2026-11-30. The `.env.example` lines wait for the owner: the settings of the owner close that file to agents.

- [x] **The puller task**
  Spec: 5.2, 8. Criteria: 54 to 58. Risks: the silent puller risk, the message order risk, the secret copies risk. Model: `claude-opus-5-5`, high (an error here loses an event or starts a run two times, and the queue API is not tested). Depends: the receive steps task, the config task.
  Files: `platform/triggers/relay.ts`, `platform/triggers/relay.test.ts`, `tests/support/fake-queue.ts`, `platform/main.ts`, `platform/main.test.ts`.
  Acceptance:
  - `tests/support/fake-queue.ts` is a server on the test machine with the pull and acknowledge calls of the pull consumer and short polling and lease facts: leases, a visibility timeout, a retry with a delay, a message that comes two times.
  - Each outcome of spec section 5.2 gets its action: acknowledge, retry in 5 seconds, or no acknowledge.
  - A message that comes two times starts one run. A stop in the middle of a batch loses none. A database that is down for 10 minutes of test time uses 3 attempts or fewer of a message.
  - A pull that is refused for 15 minutes sends one notification, and one more when it works again. 10 rejected messages in a row send it too (the secret copies risk).
  - With no `RELAY_*` values the puller does not start.
  Verify: `bun test platform/triggers/relay.test.ts platform/main.test.ts`.

- [x] **The notify task: `notify` in the result**
  Spec: 5.5. Criterion: 66. Model: `claude-sonnet-5-5`. Depends: none. Pick: the notify decision.
  Files: `platform/define/agent.ts`, `platform/runs/lifecycle.ts`, `platform/runs/lifecycle.test.ts`, `platform/notify/notifier.ts`, `platform/notify/notifier.test.ts`.
  Acceptance:
  - `AgentResult` has an optional boolean `notify`. The result schema of an agent can hold it, and the draft-07 schema check of `defineAgent` still passes.
  - A run that succeeds with `notify: true` sends one notification: the title of the run, the sentence, the URL of the run. A repeat of the end state sends none. A run without the field sends none.
  Verify: `bun test platform/notify platform/runs/lifecycle.test.ts`.

### Checkpoint: trigger
- [x] `bun run check` passes. `/code-review` on the module diff, findings fixed.

## github

The GitHub credential check comes first, if the owner made the App. With no App yet, the tasks build against the fake GitHub server, and the GitHub credential check runs before the host trial.

- [x] **The App token task: the GitHub App token provider**
  Spec: 5.4. Criteria: 62, 63. Model: `claude-sonnet-5-5`. Depends: the config task.
  Files: `platform/github/app.ts`, `platform/github/app.test.ts`, `tests/support/fake-github.ts`.
  Acceptance:
  - It signs an app token with RS256 through `node:crypto`. The test checks the signature with the public half of a key that the test makes.
  - It asks for an installation token for one repository, and keeps it for 50 minutes of test time. A repository with no installation gives a clear error.
  - `tests/support/fake-github.ts` is a server on the test machine. The check tools task and the log and diff tools task add their endpoints to it in their own files (`tests/support/fake-github-*.ts`), so the three tasks share no file.
  - No key and no token is in an error message or a log line.
  - The client that sends a request with the token accepts GET only. Any other method throws before a request leaves the service.
  - Write this test first, with this comment above it:
    ```ts
    // Contents: read lets a GitHub App create a commit comment (the
    // commit comment permission fact of the spec, and the GitHub
    // credential check got a 201). No App setting can close that write,
    // and the agent needs Contents: read for diffs. So the client is the
    // guard: it sends GET only. This test sends a POST and expects a
    // throw, and the fake GitHub server must record no request.
    ```
  Verify: `bun test platform/github`.

- [x] **The check tools task: `github.suite` and `github.history`**
  Spec: 6.2. Criteria: 61, 62. Model: `claude-sonnet-5-5`. Depends: the App token task.
  Files: `platform/tools/github/checks.ts`, `platform/tools/github/checks.test.ts`, `tests/support/fake-github-checks.ts`.
  Acceptance:
  - Both tools have the effect `read`, return errors to the model, and take no URL.
  - `github.suite` gives the check runs with the title and the summary cut at 2 000 characters, and for GitHub Actions the failed jobs with their failed steps.
  - `github.history` gives the last 10 results and names the last green commit, for a workflow and for a check of another app.
  - A result over 30 000 characters is cut with a line that names the cut.
  Verify: `bun test platform/tools/github/checks.test.ts`.

- [x] **The log and diff tools task: `github.job_log` and `github.diff`**
  Spec: 6.2. Criteria: 63, 64. Risk: the removed log risk. Model: `claude-sonnet-5-5`. Depends: the App token task.
  Files: `platform/tools/github/content.ts`, `platform/tools/github/content.test.ts`, `tests/support/fake-github-content.ts`.
  Acceptance:
  - `github.job_log` follows the redirect inside the service and returns the last 20 000 characters, with terminal control codes removed. A log of 5 MB is never held whole in the result. `find` returns the lines with 5 lines around each.
  - A log that is gone (404 or 410) gives `{ "log": null }` with the reason, not a failed call.
  - `github.diff` gives one commit, or the commits and the files between two, cut at 30 000 characters.
  - The URL of the log download is in no result.
  Verify: `bun test platform/tools/github/content.test.ts`.

- [x] **The Cloudflare build log task: `cloudflare.build_log`**
  Spec: 6.3. Risk: the Cloudflare token risk. Model: `claude-sonnet-5-5`. Depends: the config task, the Cloudflare log check. Pick: the Cloudflare tool decision.
  Files: `platform/tools/cloudflare.ts`, `platform/tools/cloudflare.test.ts`, `tests/support/fake-cloudflare.ts`.
  Acceptance:
  - It reads one build and the end of its log, 20 000 characters, from a server on the test machine with the answer shape that the Cloudflare log check recorded.
  - A log is longer than one page (the Cloudflare log check: 1 027 lines and 87 162 characters on page 1). The tool passes `result.cursor` back as `?cursor=` while `result.truncated` is true, and keeps only the end. The cursor never goes away: after the last page, a page comes back empty with the same cursor (the Cloudflare log check). So the loop also stops on an empty page or a repeated cursor, and after 20 pages at most, with a line that names the stop.
  - The input is a build id only. The account comes from the config.
  Verify: `bun test platform/tools/cloudflare.test.ts`.

### Checkpoint: github
- [x] `bun run check` passes. `/code-review` on the module diff, findings fixed.

## event-watcher

- [x] **The fixtures task: fixture events and recordings**
  Spec: 11. Model: `claude-sonnet-5-5`. Depends: none.
  Files: `tests/fixtures/github/*.json`, `tests/fixtures/sdk/event-watcher-*.jsonl`, `scripts/scrub.test.ts`.
  Acceptance:
  - Five events: a `check_suite` that failed for GitHub Actions, one for another app, one that passed, one from a fork with `head_branch: null`, and a `ping`. Each has the fields that the GitHub objects check read, with invented values only.
  - Three recordings for the fake runner: a new failure, a repeat, and a failure after a green run. Each calls the tools of spec section 6.2 by name and ends with a result of spec section 7.2.
  - The scrub test covers `tests/fixtures/github/`.
  Verify: `bun test scripts/scrub.test.ts`.

- [x] **The agent task: the `event-watcher` agent**
  Spec: 7. Criteria: 53, 59, 61, 65. Risks: the wrong signature risk, the secret in a log risk. Model: `claude-sonnet-5-5`. Depends: the receive steps task, the notify task, the check tools task, the log and diff tools task, the fixtures task, the delivery check. With the Cloudflare tool decision: the Cloudflare build log task.
  Files: `agents/event-watcher.ts`, `agents/event-watcher-event.ts`, `agents/event-watcher-prompt.ts`, `tests/event-watcher.test.ts`, `platform/tools/index.ts`.
  Acceptance:
  - `failedSuite` follows the four rules of spec section 7.1. A unit test runs it on the five fixture events.
  - The definition has the tools of spec section 7.1 and no `web.fetch`. The prompt holds the seven steps of spec section 7.2 and the line about data.
  - An integration test takes a fixture event through the receive steps, the fake runner and the real tool handlers, to a push at a push endpoint on the test machine. The repeat sends no push. The failure after a green run sends one.
  - The placeholder is gone. The agent shows in the UI with its trigger, policy and tools, with no change to `web/`.
  Verify: `bun test tests/event-watcher.test.ts agents`.

- [x] **The Relay card task: the Relay card on the Machine screen**
  Spec: 13.2. Risk: the silent puller risk. Model: `claude-fable-5-2`, high. Depends: the puller task. Pick: the Relay card decision. The owner picks the card from a mock before the build.
  Files: `platform/machine/health.ts`, `platform/http/routes/machine.ts`, `platform/http/api-types.ts`, `web/src/routes/machine.tsx`, and one test of the health value.
  Acceptance:
  - `GET /api/machine` gives the state of the puller: off, the time of the last good pull, the messages of the last hour by outcome, and the last error with no secret in it.
  - A small card shows it in the style of the other small cards. With the relay off, the card says so.
  - The no-blue, keyboard and accessibility tests of V1 pass with the card.
  Verify: `bun run test:e2e -- screens a11y no-blue`, and one screenshot beside the mock.

- [ ] **The live test task**
  Spec: 11. Criterion: 65. Risk: the small model risk. Model: `claude-sonnet-5-5`. Depends: the agent task. Needs the owner: the go for the cost of the triage quality check.
  Files: `tests/live/event-watcher.live.ts`, `scripts/checks/m2/c18-triage-quality.ts`.
  Acceptance:
  - `bun run test:live event-watcher` starts one run on the real model against the fake GitHub server. The result has a sentence, a known fold label, and a signature in the store.
  - The triage quality check runs the fixture failures with a known answer and prints the answer, the turns and the cost of each run.
  Verify: `bun run test:live event-watcher`. The report of the triage quality check goes into spec section 2.1.

- [x] **The operator notes task: operator notes, the criteria map and the spec edits**
  Spec: 12, 17. Criterion: 68. Model: `claude-sonnet-5-5`. Depends: the agent task.
  Files: `docs/host.md`, `docs/release.md`, `docs/criteria.md`, `SPEC.md`, `README.md`.
  Acceptance:
  - `docs/host.md` has the steps of the relay setup and the GitHub App setup, the redelivery steps for a stop longer than the keep time, and the rate limiting rule of the unsigned flood risk. It names no machine, no account and no host name.
  - `docs/criteria.md` maps criteria 50 to 68 to a test or a named manual check.
  - `SPEC.md` gets the edits of spec section 17.
  Verify: `bun run check` with no warning.

- [ ] **The credential start task: a run fails at its start when a tool has no credential**
  Spec: 5.7. Model: `claude-sonnet-5-5`. Depends: the agent task. Found by the review of `event-watcher`: no task owned this rule.
  Today a tool with no credential returns an error with the variable name to the model, and the run goes on. The event watcher then ends with "The log is gone" and sends a push that does not name the cause.
  Files: `platform/define/tool.ts`, `platform/runs/executor.ts`, `platform/tools/github/shared.ts` (or `checks.ts` and `content.ts`), `platform/tools/cloudflare.ts`, one test.
  Acceptance:
  - A tool can say which variables it needs and whether they are set. The executor asks each tool of the agent before it starts or resumes a run. A missing one fails the run with kind `start` and the variable name, and no model call.
  - Decide first, with the owner: does a missing Cloudflare token fail every run of the event watcher, also a GitHub Actions failure that never reads a build? Spec 5.7 says yes. A softer rule fails only on the GitHub App, which every run needs.
  Verify: `bun test platform/runs tests/event-watcher.test.ts`.

### Checkpoint: event-watcher
- [ ] `bun run check` passes. `bun run test:live event-watcher` passes. `/code-review` on the module diff, findings fixed.
- [ ] Open from the review of `event-watcher` (2026-12-01), each a decision and not a fix:
  - Two runs of the event watcher at one time can both read an empty key and both push. The store has no compare-and-set, and the executor runs the runs of one agent in parallel. A fix is a limit of one live run for each agent, a platform change.
  - Step 1 of spec 7.2 calls a failure "fixed since" only when the head commit is green. A green commit above the failing one, with a head that still runs, gives a "new failure" push for a failure that is fixed.
  - `failedSuite` drops the conclusions `startup_failure` and `action_required` (spec 7.1, the conclusions assumption). A broken workflow file then gives no run.
  - The puller writes the error text of a failed receive into `lastError` and the log (`platform/triggers/relay.ts`, the catch in `handle`). No path found puts body text in it, but nothing stops one.
- [x] Open from the operator notes task (2026-12-01):
  - Fixed: spec section 8 and the long stop risk in section 15 now say what `docs/host.md` and `SPEC.md` say. GitHub redelivers for only 3 days, and the queue keeps a message for 4 days by default. So with a keep time of 3 days or more, no redelivery brings back a message that the queue deleted by age.
  - Fixed: `scripts/checks/m2/c14-public-path.sh` now expects 404 on the route of the relay, and 404, 521, 522 or 523 outside it. All of criterion 52 stays a manual check, step 4 of "The public path check" in `docs/release.md`. The script and `docs/criteria.md` say so.
  - Fixed: `scripts/checks/m2/c17-github-deliveries.sh` now prints each delivery with the numeric id that its `--redeliver` option needs. It stops with a jq that rounds a large id.
  - Fixed: the receive steps now write one log line for each outcome, with the agent id, the delivery id and the outcome only. This makes true what the delivery page risk (spec section 15) says.
  - Fixed: `SPEC.md` section 5.12 now says iPhone push was verified on 2026-11-30.
- [ ] The public path check and the delivery check ran, and their results are in spec section 2.1.
- [ ] The owner ran the host trial (criterion 67).

## Dependency graph

- The receive steps, relay Worker, config, notify and fixtures tasks depend on nothing.
- The puller task needs the receive steps task and the config task.
- The Relay card task needs the puller task.
- The App token task needs the config task.
- The check tools task and the log and diff tools task need the App token task.
- The Cloudflare build log task needs the config task and the Cloudflare log check.
- The agent task needs the receive steps, notify, check tools, log and diff tools and fixtures tasks, and the delivery check. With the Cloudflare tool decision it needs the Cloudflare build log task too.
- The live test task (with the triage quality check) and the operator notes task need the agent task.
- The relay setup needs only the relay Worker task. The public path check needs the relay setup.
- The owner tasks sit beside the build. The GitHub App setup needs nothing. Neither setup blocks a task before the agent task, because every test below the live level uses a server on the test machine.

## Parallel plan

The V1 plan ran one child at a time (runbook section 5). This plan runs several children in one wave. The owner said yes to it on 2026-11-30, and runbook section 5 now allows it for a task list with an approved parallel plan.

Two tasks are in one wave only when they change no common file and depend on no unfinished task. The file lists above were written for that: `platform/config.ts` is changed only by the config task, `platform/define/triggers.ts` only by the receive steps task, `platform/define/agent.ts` only by the notify task, `platform/tools/index.ts` only by the agent task, `platform/main.ts` only by the puller task, and each of the App token task, the check tools task and the log and diff tools task has its own fake server file.

| Wave | Tasks at the same time | Why these can run together | Worktrees |
|---|---|---|---|
| 1 | the receive steps task, the relay Worker task, the config task, the notify task, the fixtures task | No dependency. Five separate sets of files | One for each task: 5 |
| 2 | the puller task, the App token task, the Cloudflare build log task | the puller task needs the receive steps task and the config task. The App token task and the Cloudflare build log task need the config task. The puller task is in `platform/triggers/` and `platform/main.ts`, the App token task in `platform/github/`, the Cloudflare build log task in `platform/tools/cloudflare.ts` | One for each task: 3 |
| 3 | the check tools task, the log and diff tools task, review of `trigger` | the check tools task and the log and diff tools task need the App token task and have their own files. The review fixes touch only the files of the receive steps task to the notify task | One for each: 3 |
| 4 | the Relay card task, review of `github` | the Relay card task needs the puller task and the `trigger` review, because it reads the state of the puller. It is in `platform/machine/` and `web/`. The review fixes touch `platform/github/` and `platform/tools/` | One for each: 2 |
| 5 | the agent task | It needs the `github` review: a fix can change the result of a tool that the prompt and the recordings name | None. It runs on the build branch |
| 6 | the live test task, the operator notes task | Both need the agent task. The live test task is in `tests/live/` and `scripts/checks/m2/`, the operator notes task in `docs/`, `SPEC.md` and `README.md` | One for each: 2 |
| 7 | Review of `event-watcher` | The last module | None |

Rules for a wave:

- The coordinator makes one worktree for each task of the wave, from the build branch `build/m2`, and starts one child in each.
- When a child is done, the coordinator verifies it in its worktree: the verify command and the diff.
- The coordinator then puts the commits of the wave on the build branch one after the other, and runs `bun run check` once on the result. A wave is done when that check passes.
- A task that fails its verify does not hold the others. It gets its second try (runbook section 2) while the next wave starts without the tasks that depend on it.
- The quota rule of the runbook holds for the whole wave: read the usage before the wave, and do not start it if the runway of a model does not reach its reset. Five Sonnet children at one time use the window five times as fast.

## Size

The sizes come from `tasks/log.md`: Sonnet 5.5 had a mean of 9 minutes for a task (31 tasks), Opus 5.5 of 23 (12 tasks), Fable 5.2 of 23 (5 tasks). A module review with its fixes took 9, 12 and 45 minutes in V1, a mean of 22. `docs/release.md` gives 3 to 4 minutes for `bun run check`, so each wave of more than one task adds 5 minutes for the merge and the check. All times are agent wall-clock minutes. No data says that these means hold for this milestone: the puller task and the agent task are the tasks most likely to pass them.

| Task | Model | Minutes |
|---|---|---|
| The other 12 tasks | Sonnet | 12 x 9 = 108 |
| The puller task | Opus | 23 |
| The Relay card task | Fable | 23 |
| Reviews of `trigger`, `github`, `event-watcher` | Opus, Sonnet | 3 x 22 = 66 |
| Total, one task at a time | | 220, about 3.7 hours |

| Wave | Longest part | Minutes with the merge |
|---|---|---|
| 1 | A Sonnet task, 9 | 14 |
| 2 | the puller task, 23 | 28 |
| 3 | The review, 22 | 27 |
| 4 | the Relay card task, 23 | 28 |
| 5 | the agent task, 9 | 9 |
| 6 | A Sonnet task, 9 | 14 |
| 7 | The review, 22 | 22 |
| Total, in waves | | 142, about 2.4 hours |

The parallel plan saves 78 minutes, about a third. The gain is small because the chain the config task, the App token task, the check tools task, the agent task and the three reviews run one after the other in both plans.

Not counted in either total: the waits for the owner (the picks, the relay setup, the GitHub App setup, the phone task and the host trial, the go for the triage quality check, the mock of the Relay card task), the records of the public path, GitHub credential, Cloudflare log and delivery checks (4 Sonnet records, about 9 minutes each), and the 3 tries of criterion 67 on the host. If the Cloudflare log check finds no read-only permission, the Cloudflare build log task does not run (the Cloudflare tool decision): take 9 minutes from the serial total. The total in waves stays the same, because the puller task is the longest part of wave 2.

No data gives the token use of these tasks.
