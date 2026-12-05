# Criteria map

Each criterion of spec section 15, and each criterion of the [event watcher spec](specs/m2-event-watcher.md), has a test or a named manual check. Numbers 29 to 49 belong to the coding agent milestone, and this page does not map them yet. Kinds: unit (`bun test`), e2e (`bun run test:e2e`), live (`bun run test:live`, the owner runs it, see `docs/release.md`), manual.

| # | Criterion | Test or check | Kind |
|---|---|---|---|
| 1 | New agent is one file | `tests/definition.test.ts`, "criterion 1" (loads from own folders, no import of or name of an agent in `platform/` or `web/`) | unit |
| 2 | Schedule slot, also across DST | `platform/triggers/schedule.test.ts` "the repeated local time of the autumn change starts one run", "a skipped spring slot starts once and is marked late"; `platform/triggers/slots.test.ts`, `slots-between.test.ts` (several zones); "a cron fire starts a run" on a real queue | unit |
| 3 | Late start inside the window | `schedule.test.ts` "a stop inside the window runs the slot at the start, marked late" (starts in 60 s or less); `web/src/api/transcript.test.ts` (transcript says "started late at 07:04") | unit |
| 4 | Missed after the window | `schedule.test.ts` "a stop past the window starts no run and stores a missed entry" (with range); `web/src/api/feed-view.test.ts` missed entry | unit |
| 5 | Signed webhook | `platform/triggers/webhook.test.ts` "a signed request starts one run", "a repeat of the delivery id starts none", "a bad or missing signature gets 401" | unit |
| 6 | Manual start opens the live run | `e2e/manual-start.spec.ts` "a manual start opens the live run and it streams to Done"; `platform/http/runs.test.ts` | e2e, unit |
| 7 | Hard kill, resume, no second write | `platform/runs/recovery.test.ts` "resumes a running run from the store with no user action", "a killed write with no reconcile asks the owner..."; `platform/runtime/ledger.test.ts`; `tests/live/kill-resume.live.ts` (real SIGKILL) | unit, live |
| 8 | History after a restart | `e2e/restart.spec.ts` "every run and every step is still in the UI after a restart"; `platform/http/runs.test.ts` "a new executor and server return the same records" | e2e, unit |
| 9 | Waiting run: no process, no tokens, one run after approval | `platform/controls/approvals.test.ts` "stores its approval, the run waits, and no process is left", "a waiting run adds no tokens, no cost and no new process", "a new executor resumes from the database, and the tool runs one time"; `tests/live/approval.live.ts` | unit, live |
| 10 | Denial note reaches the model | `approvals.test.ts` "three calls with one deny..."; `ledger.test.ts` "a denial does not run the call..."; `tests/live/approval.live.ts` | unit, live |
| 11 | Steer during a tool call | `platform/controls/steer.test.ts` "is stored at once, read before the next model call"; `e2e/steer.spec.ts`; `tests/live/steer.live.ts` | unit, e2e, live |
| 12 | Cancel in 5 s, keeps text | `platform/controls/cancel.test.ts` "ends during text within 5 s...", "ends during a tool call..."; `e2e/cancel.spec.ts` | unit, e2e |
| 13 | Retry from the step or the start | `platform/controls/retry.test.ts` "forks the session, reuses steps 1 to 3...", "starts a new session with the same input"; `e2e/controls.spec.ts` "Retry from the failed step..."; `tests/live/retry.live.ts` | unit, e2e, live |
| 14 | Live text | `e2e/run-view.spec.ts` "text shows while the model writes it"; `web/src/api/sse.test.ts` delta tests; `tests/live/smoke.live.ts` | e2e, unit, live |
| 15 | Reload in a turn | `e2e/run-view.spec.ts` "a reload in the middle of a turn keeps the transcript"; `platform/http/sse.test.ts` "a client in the middle of a block gets the partial text first" | e2e, unit |
| 16 | `Last-Event-ID` | `platform/http/sse.test.ts` "a client that connects again gets each event one time", "replays after Last-Event-ID" | unit |
| 17 | `system:init` tools equal the definition | `platform/runtime/init-check.test.ts`; `platform/runtime/options.test.ts` "every option set isolates the child process"; `sdk-runner.test.ts` "the run fails at start when the init tools differ"; `tests/live/smoke.live.ts` (real init) | unit, live |
| 18 | One Claude credential | `platform/runtime/env.test.ts`; "only allowlisted names pass from the source" (the exact plan-pool env), "the API pool gets only the API key and the config dir"; `options.test.ts` "the child env comes from the pool of the agent: one credential, never the other" | unit |
| 19 | API pool at budget: queued and notice | `platform/budget/enforce.test.ts` "C19: ..." | unit |
| 20 | Plan pool at budget: stop and ask | `enforce.test.ts` "C20: ..." | unit |
| 21 | Global ceiling | `enforce.test.ts` "C21: ..." | unit |
| 22 | Phone approval | Phone check in `docs/release.md`, step 3 (the 10 s limit, the tap, Approve). Parts: `platform/notify/notifier.test.ts`, `web-push.test.ts`, `web/src/sw.test.ts`, `e2e/phone-approval.spec.ts` "the screen shows the call at 390 px, and Approve changes it to the run view" | manual, unit, e2e |
| 23 | Screens match the prototype | Owner compares each screen with the UI rules of `SPEC.md` section 7. | manual |
| 24 | Blue only for running | The owner checks each screen in light and dark before a release: blue marks only a running state | manual |
| 25 | Keyboard and accessibility scan | The owner runs an axe scan and a keyboard walk of each screen before a release | manual |
| 26 | Digest mail | `examples/daily-digest/agents/daily-digest.test.ts` (scripted model, feed server and mail server on the test machine). The pack check runs it against the packed app | unit |
| 27 | Digest for 7 days | The owner's project runs the digest on the host for 7 days. "The 7-day digest check" in `docs/release.md` lists the steps | manual |
| 28 | `bun run check` | Run it before each release (`docs/release.md` step 1) | unit, e2e |

## Event watcher

| # | Criterion | Test or check | Kind |
|---|---|---|---|
| 50 | Relay answers 404, one 401, 413 and 202 | `relay/src/index.test.ts` "answers 404 to %s %s", "answers 401 to %s", "gives one answer to an agent with and without a secret", "answers 413 to a declared length above 64 KiB", "answers 413 to one counted byte above 64 KiB", "answers 202 and queues the id, time, headers and bytes"; "The public path check" in `docs/release.md` | unit, manual |
| 51 | No port or tunnel of the host is reachable from the internet | "The public path check" in `docs/release.md` | manual |
| 52 | A signed delivery starts one run in 30s or less | "The public path check" in `docs/release.md`, step 4 | manual |
| 53 | A second webhook agent is one file and one secret | `tests/definition.test.ts` "no source file of platform/ or web/ imports from agents/ or tests/", "no source file of platform/ or web/ names an agent id"; `relay/src/index.test.ts` "takes only the secret of the agent in the path"; `platform/main.test.ts` "with the relay settings the service pulls the queue and starts the run of a message, and with none the puller is off" | unit |
| 54 | A queue duplicate and a GitHub redelivery start no second run | `platform/triggers/relay.test.ts` "a message that comes again after a lost acknowledge starts no second run"; `platform/triggers/webhook.test.ts` "a repeat of the delivery id starts none and answers 200 with the run", "two requests at once with one id start one run"; "The delivery check" in `docs/release.md` | unit, manual |
| 55 | A service that is down while 3 events arrive starts 3 runs | `relay.test.ts` "a stop in the middle of a batch ends the batch and leaves the rest in the queue"; "The stopped service check" in `docs/release.md` | unit, manual |
| 56 | A stop in the middle of a batch loses none and starts none twice | `relay.test.ts` "a stop in the middle of a batch ends the batch and leaves the rest in the queue" | unit |
| 57 | A database that is down for 10m loses no message and no message uses more than 3 attempts | `relay.test.ts` "a database that is down for 10 minutes loses no message and uses 3 attempts or fewer" | unit |
| 58 | A pull refused for 15m sends one notification, and one more after | `relay.test.ts` "a pull refused for 15 minutes sends one notification, and one more when it works again" | unit |
| 59 | A passed suite, a fork and a ping start no run | the event watcher test (kept with the agent, outside this repository) "gives null for each event that must start no run", "pushes a new failure one time, and again after a green run"; `webhook.test.ts` "an event that select drops starts no run, writes no row and answers 200" | unit |
| 60 | The run input is what `select` returned | `webhook.test.ts` "the run takes what select returned, and keeps the delivery id and event name" | unit |
| 61 | Read tools only but `kv.set`, init equals the definition, no `web.fetch` | the event watcher test (kept with the agent, outside this repository) "can write only to its own store and cannot fetch a web page", "pushes a new failure one time, and again after a green run"; `platform/runtime/init-check.test.ts` "a mismatch names the missing and the extra tools" | unit |
| 62 | No read of a repository without the App, and GET only | `platform/github/app.test.ts` "throws for every method but GET, before a request leaves", "names a repository where the App is not installed", "reads with a token for that one repository"; "The GitHub credential check" in `docs/release.md` | unit, manual |
| 63 | The App key, a token and a log URL are in no event and no child env | `platform/runtime/env.test.ts` "only allowlisted names pass from the source"; `app.test.ts` "follows a redirect with no token, and hides its URL", "keeps the URL out of the error of a failed download", "keeps the credentials out of a refused token call"; `platform/tools/github/content.test.ts` "gives the model %s as an error with no URL and no token" | unit |
| 64 | A log of 5 MB is cut to 20 000 characters, and a removed log is said | `content.test.ts` "gives the end of a log of 5 MB with no control codes, and marks the cut", "gives no log and the reason when %s" | unit |
| 65 | A new failure notifies, a repeat does not, and it notifies again after a green run | the event watcher test (kept with the agent, outside this repository) "pushes a new failure one time, and again after a green run", "the verdict label decides the push, not the notify of the model" | unit |
| 66 | `notify: true` sends one notification with the run page | `platform/notify/notifier.test.ts` "sends once for a passed run that asks: its title, its sentence and its page", "sends nothing for a passed run that does not ask" | unit |
| 67 | A broken check on the host reaches the phone, 3 of 3 tries | "The host trial" in `docs/release.md` | manual |
| 68 | `bun run check` with the relay tests | Run it before each release (`docs/release.md` step 1). `bun test` runs `relay/src/index.test.ts` | unit, e2e |

## Gaps

- 7: the real SIGKILL test is live only. The unit test uses a fake runner and stored state.
- 11: "queued" is proved in the unit test, and "in the transcript" in `e2e/steer.spec.ts`. No browser test shows the queued steer in the composer.
- 24, 25: the browser audits were removed on 2026-12-01. They scored under 60 and failed on runner font rendering and timing. These criteria are manual now.
- 17: "no account connector" rests on `strictMcpConfig` in the options and on the live test. No unit test sees a real init.
- 18: the env is proved on the options. No test reads the env of a real child.
- 22: the 10 s limit and the real push need the phone. The test code does not time it.
- 23: the match with the prototype is a judgment of the owner.
- 25: the keyboard test walks each screen and drives the main controls. It does not press every control of Schedule, Machine and Usage.
- 26: no test runs the digest with a real model. The live digest test needed internals of the app, so it moved out with the agent.
- 27: needs 7 days on the host.
- 51: the public path check asks the public host name only. It does not scan the host for an open port or a tunnel, so the owner looks for them. The criterion asks for a 404 on each path of the UI and the API. The route of the relay does not cover these paths, so the script also passes 521, 522 and 523. It cannot tell which server sent a 404.
- 52: all of this criterion is a manual check, step 4 of "The public path check" in `docs/release.md`. By hand, the owner checks that a run starts, that only one run starts, and that it starts 30s or less after the delivery. The public path check script proves no part of it. Its signed requests are `check_run` events, which start no run, and it cannot read the service.
- 53: `tests/definition.test.ts` reads `platform/` and `web/src/`. No test reads `relay/` for an agent name.
- 55: the test uses a fake queue, and 2 messages wait through the stop. It does not test the keep time. The manual check covers 3 events and a real queue.
- 61: the init check reads a recorded `system:init` line. No live test runs the event watcher.
- 63: no test searches the events of a run for the key, a token or a log URL. The tests cover the errors that reach the model and the env filter.
- 65: the test uses a recorded model. The triage quality check of the event watcher spec is the first test with a real model, and it is not written.
- 67: needs the host, the relay and the phone.
