# Criteria map

Each criterion of spec section 15 has a test or a named manual check. Kinds: unit (`bun test`), e2e (`bun run test:e2e`), live (`bun run test:live`, the owner runs it, see `docs/release.md`), manual.

| # | Criterion | Test or check | Kind |
|---|---|---|---|
| 1 | New agent is one file | `tests/definition.test.ts`, "criterion 1" (loads from own folders, no import of or name of an agent in `platform/` or `web/`) | unit |
| 2 | Schedule slot, also across DST | `platform/triggers/schedule.test.ts` "the repeated local time of the autumn change starts one run", "a skipped spring slot starts once and is marked late"; `platform/triggers/slots.test.ts`, `slots-between.test.ts` (several zones); "a cron fire starts a run" on a real queue | unit |
| 3 | Late start inside the window | `schedule.test.ts` "a stop inside the window runs the slot at the start, marked late" (starts in 60 s or less); `web/src/api/transcript.test.ts` (transcript says "started late at 07:04") | unit |
| 4 | Missed after the window | `schedule.test.ts` "a stop past the window starts no run and stores a missed entry" (with range); `web/src/api/feed-view.test.ts` missed entry | unit |
| 5 | Signed webhook | `platform/triggers/webhook.test.ts` "a signed request starts one run", "a repeat of the delivery id starts none", "a bad or missing signature gets 401" | unit |
| 6 | Manual start opens the live run | `e2e/manual-start.spec.ts` "a manual start opens the live run and it streams to Passed"; `platform/http/runs.test.ts` | e2e, unit |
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
| 18 | One Claude credential | `platform/runtime/env.test.ts`; "the plan pool gets only the OAuth token and the config dir", "the API pool gets only the API key and the config dir"; `options.test.ts` "the child env comes from the pool of the agent: one credential, never the other" | unit |
| 19 | API pool at budget: queued and notice | `platform/budget/enforce.test.ts` "C19: ..." | unit |
| 20 | Plan pool at budget: stop and ask | `enforce.test.ts` "C20: ..." | unit |
| 21 | Global ceiling | `enforce.test.ts` "C21: ..." | unit |
| 22 | Phone approval | Phone check in `docs/release.md`, step 3 (the 10 s limit, the tap, Approve). Parts: `platform/notify/notifier.test.ts`, `web-push.test.ts`, `web/src/sw.test.ts`, `e2e/phone-approval.spec.ts` "the screen shows the call at 390 px, and Approve changes it to the run view" | manual, unit, e2e |
| 23 | Screens match the prototype | Owner compares each screen with the UI rules of `SPEC.md` section 7. | manual |
| 24 | No blue | The owner checks each screen in light and dark before a release | manual |
| 25 | Keyboard and accessibility scan | The owner runs an axe scan and a keyboard walk of each screen before a release | manual |
| 26 | Digest mail | `examples/daily-digest/agents/daily-digest.test.ts` (scripted model, feed server and mail server on the test machine). The pack check runs it against the packed app | unit |
| 27 | Digest for 7 days | The owner's project runs the digest on the host for 7 days. "The 7-day digest check" in `docs/release.md` lists the steps | manual |
| 28 | `bun run check` | Run it before each release (`docs/release.md` step 1) | unit, e2e |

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
