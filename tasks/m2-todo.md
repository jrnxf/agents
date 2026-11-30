# Task list: M2, the event watcher

Spec: `docs/specs/m2-event-watcher.md` ("M2 5.3" means its section 5.3). Runbook: `tasks/coordinator.md`. V1 list: `tasks/todo.md`.

Each task: the test first, then the code. Each task ends with its verify command and `bun run check`. "Criteria" are the success criteria of M2 section 12. Models and effort come from runbook section 2. Sonnet 5.5 runs at its default effort. Opus 5.5 and Fable 5.2 run at high.

A task changes about five files at most. Task ids count from T01 in this file. A line in `tasks/log.md` names them as `M2 T01`.

The owner made the picks on 2026-11-30 (M2 13.1). Each took the recommendation that this list was written for, so no task changed. D4 passed its gate C16 on 2026-11-30, so T09 runs. D5 passed its gate O3 on 2026-11-30.

## Checks

- [x] **C11: what the V1 webhook route answers, and what an unsigned request costs (W2, W5)**
  Model: the author of the spec. Needs the owner: no.
  Verify: `bun run scripts/checks/m2/c11-route-answers.ts`. Result in M2 2.1.
- [x] **C12: what GitHub holds about a check (W3, W6)**
  Model: the author of the spec. Needs the owner: no. It reads with the GitHub login of the machine.
  Verify: `bash scripts/checks/m2/c12-github-objects.sh OWNER/REPO`. Result in M2 2.1.
- [x] **C13: growth of the table of delivery ids (W4)**
  Model: the author of the spec. Needs the owner: no.
  Verify: `bun run scripts/checks/m2/c13-delivery-rows.ts`. Result in M2 2.1.
- [ ] **C14: the public path from the internet (W1, W5)**
  Model: `claude-sonnet-5-5` for the record. Needs the owner: the public path of O1 and the webhook secret.
  Verify: `HOOK_SECRET=... bash scripts/checks/m2/c14-public-path.sh <url>`, from outside the private network. Criteria 50, 51, 52.
  State: written, not run.
- [x] **C15: the scope of the GitHub credential (W7)**
  Model: `claude-sonnet-5-5` for the record. Needs the owner: the App of O2 and one installation token.
  Verify: `bash scripts/checks/m2/c15-github-credential.sh OWNER/REPO OTHER/REPO`, with the token from `scripts/checks/m2/github-app-token.sh install OWNER/REPO`. Criterion 62. It runs before T07.
  State: done on 2026-11-30. One write is open: a commit comment (F25). W7 accepts it, and T06 adds the GET-only client. Result in M2 2.1.
- [x] **C16: a read-only Cloudflare token and a build log (W6)**
  Model: `claude-sonnet-5-5` for the record. Needs the owner: a token, the account id, one build id.
  Verify: `bash scripts/checks/m2/c16-cloudflare-build-log.sh BUILD_UUID`. Its result decides pick D4 and T09.
  State: done on 2026-11-30: 200, 200, 403. D4 builds the tool. The paging run: the end of a log is the first page where `truncated` is not true. The token form names the permission "Workers Builds Configuration", Read.
- [ ] **C17: the real deliveries on GitHub (W2, W3, W16)**
  Model: `claude-sonnet-5-5` for the record. Needs the owner: the App webhook of O2, and one push to a repository with a Cloudflare check.
  Verify: `bash scripts/checks/m2/c17-github-deliveries.sh app`. Part 2 of it (which events arrive, and from which app) can run before O1: GitHub records a delivery that it could not send. It runs before T11.
  State: part 2 done on 2026-11-30. The App gets the `check_suite` events of Cloudflare (W3 closed), so no repository webhook. Parts 1 and 3 (the status with a live relay, a redelivery) and W16 wait for O1. Result in M2 2.1.
- [ ] **C18: a small model on fixture failures (W12, H1, H2)**
  Model: `claude-sonnet-5-5`. Needs the owner: the go for its cost.
  Verify: the report of the check script: the right answer in N of N fixture failures, the turns and the cost of each run.
  State: not written. It needs T07, T08 and T10.

## Owner tasks

These need an account, a DNS record or the host. No agent does them.

- [x] **Picks: D1 to D7 of M2 13.2, and corrections to H1 to H11.** Made on 2026-11-30: the recommendation for D1 to D6, the paid plan for D7, no correction to H1 to H11, and yes to the parallel plan.
- [ ] **O1: the relay at Cloudflare.** After T02. Create the queue with an HTTP pull consumer, on the paid plan of D7. Keep the default keep time of 4 days, or set up to 14 (M2 9). Deploy the Worker from `main`. Set its secret `WEBHOOK_SECRET_EVENT_WATCHER`. Give it a host name. Make an API token with Queues read and write. Make a user token (My Profile, API Tokens) with one permission, Account, "Workers Builds Configuration", Read, for `CLOUDFLARE_BUILDS_TOKEN`. Put the three `RELAY_*` values in the env of the service. `docs/host.md` (T14) has the steps.
- [ ] **O2: the GitHub App.** Create it with the settings of M2 5.4. Install it on the repositories. Put `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` in the env of the service.
  State: the App exists (id 5995920) and is installed on all repositories of the owner. The env of the service waits.
- [x] **O3: the phone.** V1 check C4 passed on 2026-11-30 (see `tasks/todo.md`). D5 stands: the diagnosis reaches the owner as a push (W11).
- [ ] **O4: criterion 67 on the host.** Break a check on a scratch repository, 3 times.

## trigger

- [ ] **T01: The shared receive steps, `eventHeader` and `select`**
  Spec: M2 5.2, 5.3. Criteria: 59, 60. Model: `claude-sonnet-5-5`. Depends: none.
  Files: `platform/define/triggers.ts`, `platform/triggers/webhook.ts`, `platform/http/routes/hooks.ts`, `platform/triggers/webhook.test.ts`, `tests/fixtures/agents/select-agent.ts`.
  Acceptance:
  - One function takes the agent id, the headers and the raw body, and returns one outcome of the table in M2 5.2. The route calls it and answers as today for every case that V1 has.
  - `select` runs after the schema and before the claim. `null` gives `ignored`: no run, no delivery row, and a 200 with `{"ignored": true}` from the route.
  - The input of the run is what `select` returned. The trigger detail holds the delivery id and the event name.
  - Every test of `webhook.test.ts` still passes with no change to its assertions.
  Verify: `bun test platform/triggers/webhook.test.ts`.

- [ ] **T02: The relay Worker**
  Spec: M2 4.3. Criteria: 50, 53. Model: `claude-sonnet-5-5`. Depends: none. Pick: D1 option A.
  Files: `relay/src/index.ts`, `relay/src/index.test.ts`, `relay/wrangler.jsonc`, `platform/tsconfig.json`, `eslint.config.js`.
  Acceptance:
  - The handler is a function of a request and an env with a queue. It follows the six steps of M2 4.3, with the same 401 and the same time for an agent with and without a secret.
  - A test with a queue in memory covers each row: 404, 415, 413 (declared and counted), 401, 400, 503, 202. The message holds the agent id, the time, the headers of the fixed list and the body as base64.
  - No dependency is added. `wrangler.jsonc` names the queue binding and holds no account id and no host name.
  - `bun run check` runs the tests and the typecheck of `relay/`.
  Verify: `bun test relay`.

- [ ] **T03: Config for the relay, the GitHub App and the Cloudflare token**
  Spec: M2 5.7. Model: `claude-sonnet-5-5`. Depends: none.
  Files: `platform/config.ts`, `platform/config.test.ts`, `.env.example`.
  Acceptance:
  - The three `RELAY_*` values are a group: all or none, as the mail group is today. The same for the two `GITHUB_APP_*` values and the two `CLOUDFLARE_BUILDS_*` values.
  - `RELAY_POLL_SECONDS` is a whole number from 1 to 3600, default 10.
  - A bad value fails at start with the name of the variable and never its value. `.env.example` holds the names and no values.
  Verify: `bun test platform/config.test.ts`.

- [ ] **T04: The puller**
  Spec: M2 5.2, 8. Criteria: 54 to 58. Risks: W1, W13, W15. Model: `claude-opus-5-5`, high (an error here loses an event or starts a run two times, and the queue API is not tested). Depends: T01, T03.
  Files: `platform/triggers/relay.ts`, `platform/triggers/relay.test.ts`, `tests/support/fake-queue.ts`, `platform/main.ts`, `platform/main.test.ts`.
  Acceptance:
  - `tests/support/fake-queue.ts` is a server on the test machine with the pull and acknowledge calls of F15 and F16: leases, a visibility timeout, a retry with a delay, a message that comes two times.
  - Each outcome of M2 5.2 gets its action: acknowledge, retry in 5 seconds, or no acknowledge.
  - A message that comes two times starts one run. A stop in the middle of a batch loses none. A database that is down for 10 minutes of test time uses 3 attempts or fewer of a message.
  - A pull that is refused for 15 minutes sends one notification, and one more when it works again. 10 rejected messages in a row send it too (W15).
  - With no `RELAY_*` values the puller does not start.
  Verify: `bun test platform/triggers/relay.test.ts platform/main.test.ts`.

- [ ] **T05: `notify` in the result**
  Spec: M2 5.5. Criterion: 66. Model: `claude-sonnet-5-5`. Depends: none. Pick: D5 option 1.
  Files: `platform/define/agent.ts`, `platform/runs/lifecycle.ts`, `platform/runs/lifecycle.test.ts`, `platform/notify/notifier.ts`, `platform/notify/notifier.test.ts`.
  Acceptance:
  - `AgentResult` has an optional boolean `notify`. The result schema of an agent can hold it, and the draft-07 schema check of `defineAgent` still passes.
  - A run that succeeds with `notify: true` sends one notification: the title of the run, the sentence, the URL of the run. A repeat of the end state sends none. A run without the field sends none.
  Verify: `bun test platform/notify platform/runs/lifecycle.test.ts`.

### Checkpoint: trigger
- [ ] `bun run check` passes. `/code-review` on the module diff, findings fixed.

## github

Gate C15 comes first, if the owner made the App. With no App yet, the tasks build against the fake GitHub server, and C15 runs before O4.

- [ ] **T06: The GitHub App token provider**
  Spec: M2 5.4. Criteria: 62, 63. Model: `claude-sonnet-5-5`. Depends: T03.
  Files: `platform/github/app.ts`, `platform/github/app.test.ts`, `tests/support/fake-github.ts`.
  Acceptance:
  - It signs an app token with RS256 through `node:crypto`. The test checks the signature with the public half of a key that the test makes.
  - It asks for an installation token for one repository, and keeps it for 50 minutes of test time. A repository with no installation gives a clear error.
  - `tests/support/fake-github.ts` is a server on the test machine. T07 and T08 add their endpoints to it in their own files (`tests/support/fake-github-*.ts`), so the three tasks share no file.
  - No key and no token is in an error message or a log line.
  - The client that sends a request with the token accepts GET only. Any other method throws before a request leaves the service.
  - Write this test first, with this comment above it:
    ```ts
    // Contents: read lets a GitHub App create a commit comment (spec F25,
    // check C15 got a 201). No App setting can close that write, and the
    // agent needs Contents: read for diffs. So the client is the guard: it
    // sends GET only. This test sends a POST and expects a throw, and the
    // fake GitHub server must record no request.
    ```
  Verify: `bun test platform/github`.

- [ ] **T07: `github.suite` and `github.history`**
  Spec: M2 6.2. Criteria: 61, 62. Model: `claude-sonnet-5-5`. Depends: T06.
  Files: `platform/tools/github/checks.ts`, `platform/tools/github/checks.test.ts`, `tests/support/fake-github-checks.ts`.
  Acceptance:
  - Both tools have the effect `read`, return errors to the model, and take no URL.
  - `github.suite` gives the check runs with the title and the summary cut at 2 000 characters, and for GitHub Actions the failed jobs with their failed steps.
  - `github.history` gives the last 10 results and names the last green commit, for a workflow and for a check of another app.
  - A result over 30 000 characters is cut with a line that names the cut.
  Verify: `bun test platform/tools/github/checks.test.ts`.

- [ ] **T08: `github.job_log` and `github.diff`**
  Spec: M2 6.2. Criteria: 63, 64. Risk: W14. Model: `claude-sonnet-5-5`. Depends: T06.
  Files: `platform/tools/github/content.ts`, `platform/tools/github/content.test.ts`, `tests/support/fake-github-content.ts`.
  Acceptance:
  - `github.job_log` follows the redirect inside the service and returns the last 20 000 characters, with terminal control codes removed. A log of 5 MB is never held whole in the result. `find` returns the lines with 5 lines around each.
  - A log that is gone (404 or 410) gives `{ "log": null }` with the reason, not a failed call.
  - `github.diff` gives one commit, or the commits and the files between two, cut at 30 000 characters.
  - The URL of the log download is in no result.
  Verify: `bun test platform/tools/github/content.test.ts`.

- [ ] **T09: `cloudflare.build_log`**
  Spec: M2 6.3. Risk: W6. Model: `claude-sonnet-5-5`. Depends: T03, C16. Pick: D4.
  Files: `platform/tools/cloudflare.ts`, `platform/tools/cloudflare.test.ts`, `tests/support/fake-cloudflare.ts`.
  Acceptance:
  - It reads one build and the end of its log, 20 000 characters, from a server on the test machine with the answer shape that C16 recorded.
  - A log is longer than one page (C16: 1 027 lines and 87 162 characters on page 1). The tool passes `result.cursor` back as `?cursor=` while `result.truncated` is true, and keeps only the end. The cursor never goes away: after the last page, a page comes back empty with the same cursor (C16). So the loop also stops on an empty page or a repeated cursor, and after 20 pages at most, with a line that names the stop.
  - The input is a build id only. The account comes from the config.
  Verify: `bun test platform/tools/cloudflare.test.ts`.

### Checkpoint: github
- [ ] `bun run check` passes. `/code-review` on the module diff, findings fixed.

## event-watcher

- [ ] **T10: Fixture events and recordings**
  Spec: M2 11. Model: `claude-sonnet-5-5`. Depends: none.
  Files: `tests/fixtures/github/*.json`, `tests/fixtures/sdk/event-watcher-*.jsonl`, `scripts/scrub.test.ts`.
  Acceptance:
  - Five events: a `check_suite` that failed for GitHub Actions, one for another app, one that passed, one from a fork with `head_branch: null`, and a `ping`. Each has the fields that C12 read, with invented values only.
  - Three recordings for the fake runner: a new failure, a repeat, and a failure after a green run. Each calls the tools of M2 6.2 by name and ends with a result of M2 7.2.
  - The scrub test covers `tests/fixtures/github/`.
  Verify: `bun test scripts/scrub.test.ts`.

- [ ] **T11: The `event-watcher` agent**
  Spec: M2 7. Criteria: 53, 59, 61, 65. Risks: W8, W10. Model: `claude-sonnet-5-5`. Depends: T01, T05, T07, T08, T10, C17. With pick D4: T09.
  Files: `agents/event-watcher.ts`, `agents/event-watcher-event.ts`, `agents/event-watcher-prompt.ts`, `tests/event-watcher.test.ts`, `platform/tools/index.ts`.
  Acceptance:
  - `failedSuite` follows the four rules of M2 7.1. A unit test runs it on the five fixture events.
  - The definition has the tools of M2 7.1 and no `web.fetch`. The prompt holds the seven steps of M2 7.2 and the line about data.
  - An integration test takes a fixture event through the receive steps, the fake runner and the real tool handlers, to a push at a push endpoint on the test machine. The repeat sends no push. The failure after a green run sends one.
  - The placeholder is gone. The agent shows in the UI with its trigger, policy and tools, with no change to `web/`.
  Verify: `bun test tests/event-watcher.test.ts agents`.

- [ ] **T12: The Relay card on the Machine screen**
  Spec: M2 13.2 D6. Risk: W1. Model: `claude-fable-5-2`, high. Depends: T04. Pick: D6 option 1. The owner picks the card from a mock before the build.
  Files: `platform/machine/health.ts`, `platform/http/routes/machine.ts`, `platform/http/api-types.ts`, `web/src/routes/machine.tsx`, and one test of the health value.
  Acceptance:
  - `GET /api/machine` gives the state of the puller: off, the time of the last good pull, the messages of the last hour by outcome, and the last error with no secret in it.
  - A small card shows it in the style of the other small cards. With the relay off, the card says so.
  - The no-blue, keyboard and accessibility tests of V1 pass with the card.
  Verify: `bun run test:e2e -- screens a11y no-blue`, and one screenshot beside the mock.

- [ ] **T13: The live test**
  Spec: M2 11. Criterion: 65. Risk: W12. Model: `claude-sonnet-5-5`. Depends: T11. Needs the owner: the go for the cost of C18.
  Files: `tests/live/event-watcher.live.ts`, `scripts/checks/m2/c18-triage-quality.ts`.
  Acceptance:
  - `bun run test:live event-watcher` starts one run on the real model against the fake GitHub server. The result has a sentence, a known fold label, and a signature in the store.
  - C18 runs the fixture failures with a known answer and prints the answer, the turns and the cost of each run.
  Verify: `bun run test:live event-watcher`. The report of C18 goes into M2 2.1.

- [ ] **T14: Operator notes, the criteria map and the spec edits**
  Spec: M2 12, 17. Criterion: 68. Model: `claude-sonnet-5-5`. Depends: T11.
  Files: `docs/host.md`, `docs/release.md`, `docs/criteria.md`, `SPEC.md`, `README.md`.
  Acceptance:
  - `docs/host.md` has the steps of O1 and O2, the redelivery steps for a stop longer than the keep time, and the rate limiting rule of W5. It names no machine, no account and no host name.
  - `docs/criteria.md` maps criteria 50 to 68 to a test or a named manual check.
  - `SPEC.md` gets the edits of M2 17.
  Verify: `bun run check` with no warning.

### Checkpoint: event-watcher
- [ ] `bun run check` passes. `bun run test:live event-watcher` passes. `/code-review` on the module diff, findings fixed.
- [ ] C14 and C17 ran, and their results are in M2 2.1.
- [ ] The owner ran O4 (criterion 67).

## Dependency graph

```
            T03 ----------+-----------+-----------+
             |            |           |           |
T01 -------> T04 ------> T12         T06         T09 (C16)
 |                                  /   \         |
 |                                T07   T08       |
 |                                  \   /         |
T05 ------------------------------> T11 <---------+
T10 ------------------------------>  |  (C17)
T02 --> O1 --> C14                   +--> T13 (C18)
                                     +--> T14
```

- T01, T02, T03, T05 and T10 depend on nothing.
- T11 is the join: it needs T01, T05, T07, T08, T10, and T09 with pick D4.
- The owner tasks sit beside the build. O1 needs only T02. O2 needs nothing. Neither blocks a task before T11, because every test below the live level uses a server on the test machine.

## Parallel plan

The V1 plan ran one child at a time (runbook section 5). This plan runs several children in one wave. The owner said yes to it on 2026-11-30, and runbook section 5 now allows it for a task list with an approved parallel plan.

Two tasks are in one wave only when they change no common file and depend on no unfinished task. The file lists above were written for that: `platform/config.ts` is changed only by T03, `platform/define/triggers.ts` only by T01, `platform/define/agent.ts` only by T05, `platform/tools/index.ts` only by T11, `platform/main.ts` only by T04, and each of T06, T07 and T08 has its own fake server file.

| Wave | Tasks at the same time | Why these can run together | Worktrees |
|---|---|---|---|
| 1 | T01, T02, T03, T05, T10 | No dependency. Five separate sets of files | One for each task: 5 |
| 2 | T04, T06, T09 | T04 needs T01 and T03. T06 and T09 need T03. T04 is in `platform/triggers/` and `platform/main.ts`, T06 in `platform/github/`, T09 in `platform/tools/cloudflare.ts` | One for each task: 3 |
| 3 | T07, T08, review of `trigger` | T07 and T08 need T06 and have their own files. The review fixes touch only the files of T01 to T05 | One for each: 3 |
| 4 | T12, review of `github` | T12 needs T04 and the `trigger` review, because it reads the state of the puller. It is in `platform/machine/` and `web/`. The review fixes touch `platform/github/` and `platform/tools/` | One for each: 2 |
| 5 | T11 | It needs the `github` review: a fix can change the result of a tool that the prompt and the recordings name | None. It runs on the build branch |
| 6 | T13, T14 | Both need T11. T13 is in `tests/live/` and `scripts/checks/m2/`, T14 in `docs/`, `SPEC.md` and `README.md` | One for each: 2 |
| 7 | Review of `event-watcher` | The last module | None |

Rules for a wave:

- The coordinator makes one worktree for each task of the wave, from the build branch `build/m2`, and starts one child in each.
- When a child is done, the coordinator verifies it in its worktree: the verify command and the diff.
- The coordinator then puts the commits of the wave on the build branch one after the other, and runs `bun run check` once on the result. A wave is done when that check passes.
- A task that fails its verify does not hold the others. It gets its second try (runbook section 2) while the next wave starts without the tasks that depend on it.
- The quota rule of the runbook holds for the whole wave: read the usage before the wave, and do not start it if the runway of a model does not reach its reset. Five Sonnet children at one time use the window five times as fast.

## Size

The sizes come from `tasks/log.md`: Sonnet 5.5 had a mean of 9 minutes for a task (31 tasks), Opus 5.5 of 23 (12 tasks), Fable 5.2 of 23 (5 tasks). A module review with its fixes took 9, 12 and 45 minutes in V1, a mean of 22. `docs/release.md` gives 3 to 4 minutes for `bun run check`, so each wave of more than one task adds 5 minutes for the merge and the check. All times are agent wall-clock minutes. No data says that these means hold for M2: T04 and T11 are the tasks most likely to pass them.

| Task | Model | Minutes |
|---|---|---|
| T01, T02, T03, T05, T06, T07, T08, T09, T10, T11, T13, T14 | Sonnet | 12 x 9 = 108 |
| T04 | Opus | 23 |
| T12 | Fable | 23 |
| Reviews of `trigger`, `github`, `event-watcher` | Opus, Sonnet | 3 x 22 = 66 |
| Total, one task at a time | | 220, about 3.7 hours |

| Wave | Longest part | Minutes with the merge |
|---|---|---|
| 1 | A Sonnet task, 9 | 14 |
| 2 | T04, 23 | 28 |
| 3 | The review, 22 | 27 |
| 4 | T12, 23 | 28 |
| 5 | T11, 9 | 9 |
| 6 | A Sonnet task, 9 | 14 |
| 7 | The review, 22 | 22 |
| Total, in waves | | 142, about 2.4 hours |

The parallel plan saves 78 minutes, about a third. The gain is small because the chain T03, T06, T07, T11 and the three reviews run one after the other in both plans.

Not counted in either total: the waits for the owner (the picks, O1 to O4, the go for C18, the mock of T12), the records of C14 to C17 (4 Sonnet records, about 9 minutes each), and the 3 tries of criterion 67 on the host. If C16 finds no read-only permission, T09 does not run (D4): take 9 minutes from the serial total. The total in waves stays the same, because T04 is the longest part of wave 2.

No data gives the token use of these tasks.
