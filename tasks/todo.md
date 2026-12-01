# Task list: Agents Platform V1

Plan: `tasks/plan.md`. Spec: `SPEC.md`. Runbook: `tasks/coordinator.md`.

Each task: the test first, then the code. Each task ends with its verify command and `bun run check`. "Criteria" are the success criteria of spec 15. Models and effort come from runbook section 2. Sonnet 5.5 runs at its default effort. Opus 5.5 and Fable 5.2 run at high.

A task changes about five files at most. T16 is the one exception: it copies the prototype files with no change, and changes five files at most.

## Checks

- [x] **C1: defer with several tool calls in one turn (R2, R3)**
  Model: `claude-sonnet-5-5`. Needs the owner: no.
  Verify: the report of the check script. Result in `tasks/plan.md`.
- [x] **C1b: a rule for several approvals in one turn (R2)**
  Model: `claude-sonnet-5-5`. Needs the owner: no.
  Verify: the report of the check script. Result in `tasks/plan.md` and spec 5.7.
- [x] **C1c: the prompt line "Call at most one tool per message." with a `defer` hook (R2)**
  Model: `claude-sonnet-5-5`. Needs the owner: no.
  Verify: the report of the check script. Result in `tasks/plan.md`.
- [x] **C2: windows of `rate_limit_event`, utilization change in one run, memory of one `claude` process (R5, R7)**
  Model: `claude-sonnet-5-5`. Needs the owner: no.
  Verify: the report of the check script. Result in `tasks/plan.md`.
- [ ] **C3: can a `claude setup-token` token read plan usage (R1)**
  Model: `claude-sonnet-5-5`. Needs the owner: the token.
  Verify: the report of the check script. If it fails, T32 uses only `rate_limit_event`.
- [x] **C4: Web Push on the phone of the owner (R12)**
  Model: `claude-sonnet-5-5` made the page. Needs the owner: the phone and an HTTPS origin.
  Verify: manual check on the phone: subscribe, get one push in 10 seconds or less, tap opens the URL. If it fails, T35 builds the Pushover channel.
  Result, 2026-11-30: passed on an iPhone, in the app on the Home Screen. The owner subscribed in the menu of the app. A one-off script on the host sent a push through `web.push.apple.com`, and it answered 201. The alert came within 10 seconds, and a tap opened the route of the payload (`/runs`). So T35 keeps Web Push.

## foundation

- [x] **T01: Repository scaffold and `bun run check`**
  Spec: 9, 10, 12. Model: `claude-sonnet-5-5`. Depends: none.
  Files: `package.json`, `tsconfig.json`, `platform/tsconfig.json`, `eslint.config.js`, `.prettierrc`, `.gitignore`.
  Acceptance:
  - `typecheck`, `lint`, `format:check`, `test` and `check` scripts exist. `test:e2e` and `test:live` are stubs that say "not set up yet" and exit 0 until T19 and T11.
  - TypeScript is strict with `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters`. ESLint bans `any` and `@ts-ignore`.
  - Prettier: no semicolons, double quotes, 2 spaces, trailing commas `es5`, width 80.
  Verify: `bun install && bun run check`.

- [x] **T02: Config from the environment**
  Spec: 5.3, 5.13, 5.15. Model: `claude-sonnet-5-5`. Depends: T01.
  Files: `platform/config.ts`, `platform/config.test.ts`, `.env.example`.
  Acceptance:
  - A Zod schema parses the environment: database URL, data directory, origin, live run limit (1 to 9), plan ceiling, monthly API credit amount (R11), mail and push settings, webhook secrets.
  - A bad value fails at start with the name of the variable and never its value.
  - `.env.example` holds the names and no values.
  Verify: `bun test platform/config.test.ts`.

- [x] **T03: Database access, migrations and the test cluster**
  Spec: 5.1, 9, 13. Plan: P2, P4. Model: `claude-sonnet-5-5`. Depends: T02.
  Files: `platform/db/pool.ts`, `platform/db/migrate.ts`, `platform/db/migrations/0001_init.sql`, `tests/support/postgres.ts`, `platform/db/migrate.test.ts`.
  Acceptance:
  - `tests/support/postgres.ts` starts a throwaway PostgreSQL 17 cluster with `initdb` in a temp folder, and stops it after the tests.
  - `bun run db:migrate` applies the SQL files in order. A second run applies nothing.
  - `node-pg-migrate` runs on Bun. If it does not, the task uses the fallback runner of P2 and records why.
  Verify: `bun test platform/db`.

- [x] **T04: `defineTool` and tool names**
  Spec: 5.6, 6. Model: `claude-sonnet-5-5`. Depends: T01.
  Files: `platform/define/tool.ts`, `platform/define/names.ts`, `platform/define/tool.test.ts`.
  Acceptance:
  - A tool has a name `server.tool`, a description, an effect (`read` or `write`), a Zod input, an optional `approval`, `reconcile` and `returnErrors` flag, and a handler.
  - `server.tool` maps to `mcp__server__tool` and back. A bad name fails at definition time.
  Verify: `bun test platform/define`.

- [x] **T05: `defineAgent`, triggers and the default policy**
  Spec: 5.7, 5.9, 5.10, 6. Assumptions: A5, A13. Model: `claude-sonnet-5-5`. Depends: T04.
  Files: `platform/define/agent.ts`, `platform/define/triggers.ts`, `platform/define/index.ts`, `platform/define/agent.test.ts`.
  Acceptance:
  - `defineAgent` takes the shape of spec 6. `schedule`, `webhook` and `manual` build triggers. A placeholder needs only an id, a description and its order.
  - The policy defaults to `auto` for `read` tools and `ask` for `write` tools. The file can change a rule.
  - Each `ask` tool gets a required `reason` field in its input schema.
  Verify: `bun test platform/define`.

- [x] **T06: Agent registry and the placeholder agents**
  Spec: 6, 15 criterion 1. Assumption: A11. Model: `claude-sonnet-5-5`. Depends: T05.
  Files: `platform/registry.ts`, `platform/registry.test.ts`, `agents/event-watcher.ts`, `agents/long-research.ts`, `agents/coding-agent.ts`.
  Acceptance:
  - The registry loads every file in a folder at start: `agents/` in the service, `tests/fixtures/agents/` in tests.
  - Two agents with one id, or a bad definition, fail at start with the file name.
  - The three later agents are placeholders.
  Verify: `bun test platform/registry.test.ts`.

### Checkpoint: foundation
- [x] `bun run check` passes. `/code-review` on the module diff, findings fixed.

## runner

- [x] **T07: Postgres session store**
  Spec: 5.5, T2, T3. Model: `claude-opus-5-5`, high. Depends: T03.
  Files: `platform/runtime/session-store.ts`, `platform/db/migrations/0002_sessions.sql`, `platform/runtime/session-store.test.ts`.
  Acceptance:
  - The code starts from the Postgres reference adapter of the SDK repository, with its licence notice and a link to the source commit.
  - An integration test writes, reads and lists entries, and the store key follows `cwd`.
  Verify: `bun test platform/runtime/session-store.test.ts`.

- [x] **T08: Recorded SDK messages and the event mapper**
  Spec: 5.4, 13. Risk: U4. Model: `claude-opus-5-5`, high. Depends: T04.
  Files: `scripts/record-sdk.ts`, `tests/fixtures/sdk/*.jsonl`, `platform/runtime/events.ts`, `platform/runtime/map-events.ts`, `platform/runtime/map-events.test.ts`.
  Acceptance:
  - The recordings cover: a text turn with deltas, a thinking block, a tool call, a defer and its resume (with `tool_deferred_unavailable`), an error result and a `rate_limit_event`.
  - Each recording is scrubbed. A test fails on a local path, an email address, or an id that is not invented.
  - The mapper turns each recording into platform events with sequence numbers, steps, token counts and cost.
  Verify: `bun test platform/runtime/map-events.test.ts`.

- [x] **T09: Query options, isolation and tool wrapping**
  Spec: 5.6, 5.7, 5.11. Criteria: 17, 18. Risk: U1. Model: `claude-opus-5-5`, high. Depends: T05, T08.
  Files: `platform/runtime/options.ts`, `platform/runtime/env.ts`, `platform/runtime/wrap-tools.ts`, `platform/runtime/options.test.ts`.
  Acceptance:
  - Every option set has `strictMcpConfig: true`, `settingSources: []`, `tools: []`, `sessionStoreFlush: 'eager'`, `includePartialMessages: true`, and a config directory of the service. The system prompt holds no line that limits the calls of a turn (spec 5.7).
  - The `env` comes from an allowlist and holds exactly one credential for the pool of the agent.
  - Tools become SDK tools in one in-process server. The wrapper removes `reason` before the handler. The task records how the handler learns its `tool_use_id` (U1) in `tasks/plan.md`.
  Verify: `bun test platform/runtime/options.test.ts`.

- [x] **T10: Runner boundary and the SDK runner**
  Spec: 5.1, 5.2, 5.8, 5.11. Model: `claude-opus-5-5`, high. Depends: T07, T09.
  Files: `platform/runtime/runner.ts`, `platform/runtime/sdk-runner.ts`, `platform/runtime/init-check.ts`, `platform/runtime/init-check.test.ts`.
  Acceptance:
  - The `Runner` interface: start or resume a run, push a steer message, interrupt. It yields platform events. Only `platform/runtime/` imports the SDK.
  - The SDK runner uses streaming input mode and reads each stream to its last result (T7).
  - The run fails at start when the `tools` of `system:init` differ from the definition.
  Verify: `bun test platform/runtime`.

- [x] **T11: Fake runner and the live smoke test**
  Spec: 13. Criteria: 14, 17. Model: `claude-opus-5-5`, high. Depends: T10.
  Files: `platform/runtime/fake-runner.ts`, `platform/runtime/fake-runner.test.ts`, `tests/live/smoke.live.ts`, `package.json`.
  Acceptance:
  - The fake runner plays a recording through the same mapper, with steer, interrupt and defer, at a set speed.
  - `bun run test:live` starts one real run on a small model: it streams text, and the `system:init` tool list equals the definition.
  Verify: `bun test platform/runtime && bun run test:live`.

### Checkpoint: runner
- [x] `bun run check` passes. `bun run test:live` passes. `/code-review` on the module diff, findings fixed.

## runs, and the first slice of web

- [x] **T12: HTTP server, guards and the agent routes**
  Spec: 5.13, 5.14. Assumptions: A6, A7. Model: `claude-sonnet-5-5`. Depends: T06.
  Files: `platform/http/server.ts`, `platform/http/guards.ts`, `platform/http/routes/agents.ts`, `platform/http/api-types.ts`, `platform/http/server.test.ts`.
  Acceptance:
  - `Bun.serve` serves the API and the built UI files, with a fallback to `index.html` for UI routes.
  - A request with a wrong `Host` or `Origin` gets a 403. A state change that is not JSON gets a 415.
  - `GET /api/agents` and `GET /api/agents/:id` return the definition fields of spec 5.14.
  Verify: `bun test platform/http`.

- [x] **T13: Run records and the run lifecycle**
  Spec: 5.3. Assumption: A12. Model: `claude-sonnet-5-5`. Depends: T03, T08.
  Files: `platform/db/migrations/0003_runs.sql`, `platform/db/runs.ts`, `platform/runs/lifecycle.ts`, `platform/runs/lifecycle.test.ts`, `platform/db/runs.test.ts`.
  Acceptance:
  - Tables for runs, steps and the event log. A run number counts up for each agent.
  - A pure state machine allows only the moves of spec 5.3. A failed run names its failed step.
  - The result sentence and the fold label come from structured output.
  Verify: `bun test platform/runs platform/db/runs.test.ts`.

- [x] **T14: Run executor and the run routes**
  Spec: 5.3, 5.14. Criterion: 8. Model: `claude-sonnet-5-5`. Depends: T11, T12, T13.
  Files: `platform/runs/executor.ts`, `platform/runs/executor.test.ts`, `platform/http/routes/runs.ts`, `tests/fixtures/agents/echo.ts`.
  Acceptance:
  - The executor runs a run on the runner, appends events, and writes steps with duration, tokens and cost.
  - Above the live run limit, a new run stays `queued` and starts when a slot is free.
  - `GET /api/runs/:id` and `GET /api/agents/:id/runs` return the records, also after a restart.
  Verify: `bun test platform/runs`.

- [x] **T15: The two SSE streams**
  Spec: 5.4. Criteria: 14, 15, 16. Model: `claude-sonnet-5-5`. Depends: T14.
  Files: `platform/runs/live-buffer.ts`, `platform/http/sse.ts`, `platform/http/routes/events.ts`, `platform/http/sse.test.ts`.
  Acceptance:
  - `GET /api/runs/:id/events` replays from `Last-Event-ID`, then follows. A client that connects again gets each event one time.
  - A client that connects in the middle of a block gets the partial text first. Deltas are not in the event log.
  - `GET /api/events` streams the state of all live runs.
  Verify: `bun test platform/http/sse.test.ts`.

- [x] **T16: Bring the prototype into `web/`**
  Spec: 7. Assumption: A6. Model: `claude-sonnet-5-5`. Depends: T01.
  Files copied with no change: `web/src/components/ui/*`, `web/src/components/run/*`, `web/src/lib/*`, `web/src/hooks/*`, `web/src/index.css`. Files changed: `web/vite.config.ts`, `web/tsconfig.json`, `web/components.json`, `web/index.html`, `web/src/main.tsx`.
  Acceptance:
  - The coordinator reads each file before it enters the repository: invented data only, no path, no name.
  - Review-only parts stay out: the section demos, the dock variant, the two overview variants that lost, the single-file build.
  - `bun run build` builds the UI. The Vite dev server proxies `/api` to the service.
  Verify: `bun run build`, and one screenshot of the shell beside the prototype.

- [x] **T17: Routes, queries and the SSE client**
  Spec: 7, 5.4. Model: `claude-sonnet-5-5`. Depends: T15, T16.
  Files: `web/src/router.tsx`, `web/src/api/client.ts`, `web/src/api/queries.ts`, `web/src/api/sse.ts`, `web/src/api/sse.test.ts`.
  Acceptance:
  - Code routes for Home, Agent, Run, Usage and the phone approval. The prototype store is gone from these paths.
  - Query hooks for each route of spec 5.14 that exists so far.
  - The SSE client resumes with `Last-Event-ID` and applies each event one time.
  Verify: `bun test web/src/api`.

- [x] **T18: Run view on live data**
  Spec: 7 (Run view). Criteria: 14, 15. Model: `claude-fable-5-2`, high. Depends: T17.
  Files: `web/src/components/run/run-view.tsx`, `web/src/components/run/transcript.tsx`, `web/src/components/run/steps.tsx`, `web/src/routes/run.tsx`.
  Acceptance:
  - The transcript renders events: text token by token, thinking, tool calls with input and output, and the grid with step number, duration, cost and tokens.
  - The view stays at the newest step. Earlier steps of a long run fold into one group line.
  - The look matches the prototype in light and dark themes.
  Verify: `bun run build`, and screenshots of a live and a finished run beside the prototype.

- [x] **T19: Browser tests against the fake runner**
  Spec: 13. Criteria: 14, 15. Assumption: A8. Risk: U5. Model: `claude-sonnet-5-5`. Depends: T18. Needs the owner: the go to install Chromium.
  Files: `playwright.config.ts`, `e2e/support/service.ts`, `e2e/run-view.spec.ts`, `package.json`.
  Acceptance:
  - `bun run test:e2e` starts the service with the fake runner and a test cluster.
  - A test sees text arrive while the fake model writes it.
  - A test reloads in the middle of a turn and sees the full transcript and the partial text.
  Verify: `bun run test:e2e`.

### Checkpoint A: a manual run streams in the browser
- [x] `bun run check` passes, with `test:e2e`. `/code-review` on the module diff, findings fixed. Report to the owner.

## triggers

- [x] **T20: Slot matching in a time zone**
  Spec: 5.9. Plan: P5. Criterion: 2. Assumption: A4. Model: `claude-sonnet-5-5`. Depends: T05.
  Files: `platform/triggers/slots.ts`, `platform/triggers/slots.test.ts`.
  Acceptance:
  - For a cron expression and an IANA time zone: the UTC candidate line, the match of a UTC minute, the local slot key.
  - Unit tests cover the spring and autumn DST changes in two time zones, and a zone with a half-hour offset.
  - The catch-up window must be shorter than the period, or the definition fails.
  Verify: `bun test platform/triggers/slots.test.ts`.

- [x] **T21: Cron in the queue, catch-up and missed slots**
  Spec: 5.5, 5.9. Criteria: 3, 4. Assumption: A4. Risk: R6. Model: `claude-sonnet-5-5`. Depends: T14, T20.
  Files: `platform/triggers/queue.ts`, `platform/triggers/schedule.ts`, `platform/db/migrations/0004_triggers.sql`, `platform/triggers/schedule.test.ts`.
  Acceptance:
  - graphile-worker runs inside the service on Bun. Each schedule has a cron line with `fill`. At start, the service releases the locks of earlier workers.
  - A stop inside the window: the run starts in 60 seconds or less after the start, and its transcript says that it started late.
  - A stop past the window: no run, and a missed entry with the time range from the heartbeat.
  Verify: `bun test platform/triggers`.

- [x] **T22: Webhook route**
  Spec: 5.9, 5.13. Criterion: 5. Model: `claude-sonnet-5-5`. Depends: T14.
  Files: `platform/triggers/webhook.ts`, `platform/http/routes/hooks.ts`, `tests/fixtures/agents/webhook-agent.ts`, `platform/triggers/webhook.test.ts`.
  Acceptance:
  - A signed request starts one run with the body as input.
  - A repeat of the same delivery id starts none. A bad signature gets a 401.
  - Adding the fixture agent changes no file in `platform/` or `web/` (criterion 1).
  Verify: `bun test platform/triggers/webhook.test.ts`.

- [x] **T23: Manual start**
  Spec: 5.9, 7 (Start a run). Criterion: 6. Model: `claude-sonnet-5-5`. Depends: T19.
  Files: `platform/http/routes/runs.ts`, `web/src/components/start-dialog.tsx`, `e2e/manual-start.spec.ts`.
  Acceptance:
  - `POST /api/runs` checks the input against the definition and starts a run.
  - The Start dialog lists agents, takes the input with its label, and shows how the run pays.
  - After the start, the browser opens the live run.
  Verify: `bun run test:e2e -- manual-start`.

### Checkpoint: triggers
- [x] `bun run check` passes. `/code-review` on the module diff, findings fixed.

## controls

- [x] **T24: Cancel**
  Spec: 5.8. Criterion: 12. Model: `claude-sonnet-5-5`. Depends: T14.
  Files: `platform/controls/cancel.ts`, `platform/http/routes/controls.ts`, `tests/fixtures/agents/slow-tool.ts`, `platform/controls/cancel.test.ts`.
  Acceptance:
  - A cancel of a live run ends it in 5 seconds or less. The transcript keeps the partial text and gets an end marker.
  - A cancel of a `waiting` run needs no process.
  Verify: `bun test platform/controls/cancel.test.ts`.

- [x] **T25: Steer**
  Spec: 5.8. Criterion: 11. Risk: U3. Model: `claude-opus-5-5`, high (steer with priority `next` is not tested). Depends: T24.
  Files: `platform/controls/steer.ts`, `platform/controls/steer.test.ts`, `tests/live/steer.live.ts`.
  Acceptance:
  - A live test first shows that a message with priority `next`, sent during a tool call, is in the context of the next model turn.
  - A queued message shows as queued, and the owner can remove it before the model reads it.
  - A message during `waiting` becomes the note for the answer.
  Verify: `bun test platform/controls/steer.test.ts && bun run test:live -- steer`.

- [x] **T26: Approvals**
  Spec: 5.7, T6, T7, T8. Criteria: 9, 10. Assumptions: A5, A13. Risk: R2 (results of C1, C1b and C1c). Model: `claude-opus-5-5`, high. Depends: T24, C1, C1b, C1c.
  Files: `platform/controls/approvals.ts`, `platform/db/migrations/0005_approvals.sql`, `tests/fixtures/agents/ask-agent.ts`, `platform/controls/approvals.test.ts`, `tests/live/approval.live.ts`.
  Acceptance:
  - An `ask` call stores the approval (question, effect, fields, body, reason), sets the run to `waiting`, and the process ends. A waiting run has no process.
  - Approve resumes with `allow`, and the tool runs one time, also after a restart. Deny resumes with `deny` and the note.
  - Several `ask` calls in one turn follow spec 5.7: one approval for each call, one resume after the last answer, a match on name and input, each answer used one time, "not used" at the end for an answer with no repeat call. A test with recorded SDK fixtures covers two and three calls, and one tool never runs two times.
  Verify: `bun test platform/controls/approvals.test.ts && bun run test:live -- approval`.

- [x] **T27: Retry**
  Spec: 5.8. Criterion: 13. Assumption: A12. Risk: U3. Model: `claude-opus-5-5`, high (`forkSession` is not tested). Depends: T24.
  Files: `platform/controls/retry.ts`, `tests/fixtures/agents/failing-tool.ts`, `platform/controls/retry.test.ts`, `tests/live/retry.live.ts`.
  Acceptance:
  - Retry from the failed step forks the failed session. The new transcript marks the earlier steps as reused. The failed run does not change.
  - Retry from the start makes a new session with the same input.
  - Both have the trigger `retry` and a link to the failed run.
  Verify: `bun test platform/controls/retry.test.ts && bun run test:live -- retry`.

- [x] **T28: The controls in the run view**
  Spec: 7 (Run view). Criteria: 9 to 13. Model: `claude-fable-5-2`, high. Depends: T23, T25, T26, T27.
  Files: `web/src/components/run/steps.tsx`, `web/src/components/run/run-view.tsx`, `web/src/components/run/pinned-bar.tsx`, `web/src/components/run/composer.tsx`, `e2e/controls.spec.ts`.
  Acceptance:
  - The approval card at its step, with Deny, Approve and a note. Retry buttons at a failed step.
  - The pinned bar shows Deny, Approve (or Retry) and "Jump to step" when the buttons leave the view.
  - The composer: the queued steer line with remove, and the stop button while the field is empty and the run is live.
  Verify: `bun run test:e2e -- controls`, and screenshots beside the prototype.

- [x] **T29: Phone approval screen**
  Spec: 7 (Phone approval). Model: `claude-fable-5-2`, high. Depends: T28.
  Files: `web/src/routes/approval.tsx`, `web/src/components/phone-approval.tsx`, `e2e/phone-approval.spec.ts`.
  Acceptance:
  - At 390 px: the effect in plain words, the reason, the fields, the start of the body, Approve and Deny at the bottom, an optional note.
  - After the answer, the screen changes to the run view.
  Verify: `bun run test:e2e -- phone-approval`, and a screenshot at 390 px beside the prototype.

### Checkpoint B: the four controls work
- [x] `bun run check` passes. `/code-review` on the module diff, findings fixed. Report to the owner.

## resume

- [x] **T30: Tool call ledger**
  Spec: 5.6, T4. Criterion: 7. Risk: U1. Model: `claude-opus-5-5`, high. Depends: T26.
  Files: `platform/runtime/ledger.ts`, `platform/db/migrations/0008_ledger.sql`, `platform/runtime/ledger.test.ts`, `tests/fixtures/agents/write-tool.ts`.
  Acceptance:
  - The wrapper records the start before the handler, and the result after it.
  - After a resume, the model gets the recorded result of an interrupted call.
  - A `write` call with a start and no result runs `reconcile`, or sets the run to `waiting` and asks the owner. A `write` tool never runs two times for one call, also with two equal calls in one turn.
  Verify: `bun test platform/runtime/ledger.test.ts`.

- [x] **T31: Recovery at start and the stop for a deploy**
  Spec: 5.5. Criteria: 7, 8, 9. Risk: R4. Model: `claude-opus-5-5`, high. Depends: T21, T30.
  Files: `platform/runs/recovery.ts`, `platform/runs/recovery.test.ts`, `platform/main.ts`, `tests/live/kill-resume.live.ts`.
  Acceptance:
  - At start, every `running` run resumes from the store, with no user action.
  - A stop signal interrupts live runs, exits, and the next start resumes them.
  - The live test: a hard kill during a tool call, then a start. Finished steps do not run again, and the `write` tool runs one time.
  Verify: `bun test platform/runs/recovery.test.ts && bun run test:live -- kill-resume`.

### Checkpoint C: kill and resume
- [x] `bun run check` passes. `bun run test:live` passes. `/code-review` on the module diff, findings fixed.

## budget

- [x] **T32: Usage samples and the usage route**
  Spec: 5.10. Risks: R1 (result of C3), R5 (result of C2), R8, R11. Model: `claude-opus-5-5`, high. Depends: T14.
  Files: `platform/budget/samples.ts`, `platform/db/migrations/0009_usage.sql`, `platform/http/routes/usage.ts`, `platform/budget/samples.test.ts`, `tests/live/usage.live.ts`.
  Acceptance:
  - Each `rate_limit_event` stores a sample of each window that it carries: the typed `utilization` first, `unifiedWindows` second (C2). A recorded fixture of the C2 event shape covers it. Each run stores its `total_cost_usd`, labelled as an estimate.
  - The experimental usage call is optional. The service works without it.
  - `GET /api/usage` returns the plan windows, the API credits of the month and the budget of each agent.
  Verify: `bun test platform/budget && bun run test:live -- usage` (the live test fails if the event holds no utilization value).

- [x] **T33: Budget rules**
  Spec: 5.10. Criteria: 19, 20, 21. Risk: R7 (result of C2). Model: `claude-opus-5-5`, high. Depends: T26, T32.
  Files: `platform/budget/rules.ts`, `platform/budget/rules.test.ts`, `platform/budget/enforce.ts`, `platform/budget/enforce.test.ts`.
  Acceptance:
  - An agent at its budget acts as its file says (`ask` or `queue`). A plan-pool agent counts its budget as the sum of `total_cost_usd` of its runs in the current 7-day window (spec 5.10, C2).
  - At the global ceiling, no plan-pool run starts.
  - A rejection by the plan pauses the run until the reset time of the window.
  Verify: `bun test platform/budget`.

- [x] **T34: Usage screen and the sidebar card**
  Spec: 7 (Usage). Model: `claude-sonnet-5-5`. Depends: T19, T32.
  Files: `web/src/routes/usage.tsx`, `web/src/components/usage-card.tsx`, `e2e/usage.spec.ts`.
  Acceptance:
  - The screen shows the plan window with the agent ceiling, the API credits and each budget, from `GET /api/usage`.
  - It shows only the windows that a stable source gives (R5).
  Verify: `bun run test:e2e -- usage`.

### Checkpoint: budget
- [x] `bun run check` passes. `/code-review` on the module diff, findings fixed.

## notify

Gate C4 comes first. Its result picks the first channel of T35.

- [x] **T35: Channel interface and the first channel**
  Spec: 5.12. Model: `claude-sonnet-5-5`. Depends: T12, C4.
  Files: `platform/notify/channel.ts`, `platform/notify/web-push.ts`, a push migration with the next free number (node-pg-migrate rejects a file that sorts before an applied one), `platform/http/routes/push.ts`, `platform/notify/web-push.test.ts`.
  Acceptance:
  - One interface: send a notification with a title, a body and a URL. A second channel (Pushover, or APNs later) joins with no change to the callers.
  - Web Push: VAPID from the environment, an encrypted payload of 4 KB or less, subscriptions stored and removed by the routes, a subscription deleted on 404 or 410.
  - An integration test sends to a local HTTPS push endpoint (`web-push` 4.0.0 sends only to `https`, see the C4 result) and reads the request. If C4 failed, the channel is Pushover and the test reads its POST, with the `url` at 512 characters or less.
  Verify: `bun test platform/notify`.

- [x] **T36: The callers and the installable web app**
  Spec: 5.12. Criterion: 22. Assumption: A10. Model: `claude-sonnet-5-5`. Depends: T33, T35.
  Files: `platform/notify/notifier.ts`, `platform/notify/notifier.test.ts`, `web/public/manifest.webmanifest`, `web/public/sw.js`, `web/src/components/notifications-button.tsx`.
  Acceptance:
  - A notification goes out when a run needs an approval, when an agent reaches its budget, and when a run fails. The text holds the agent, the question and the title of the call, and no tool output.
  - The manifest has `display: standalone`. The service worker shows every push and opens its URL on a tap.
  - A button turns notifications on.
  Verify: `bun test platform/notify`, and the manual check of criterion 22 on the phone of the owner.

### Checkpoint: notify
- [x] `bun run check` passes. `/code-review` on the module diff, findings fixed.

## built-in tools

- [x] **T37: Key-value store and `fetch`**
  Spec: 3, 6, 5.14. Model: `claude-sonnet-5-5`. Depends: T30.
  Files: `platform/tools/kv.ts`, `platform/tools/fetch.ts`, `platform/db/migrations/0012_store.sql`, `platform/tools/kv.test.ts`, `platform/http/routes/agents.ts`.
  Acceptance:
  - `kv.get` and `kv.set` read and write the store of the agent of the run, and nothing else.
  - `fetch` is a `read` tool with a size limit and a time limit.
  - `GET /api/agents/:id/store` returns keys, values and update times.
  Verify: `bun test platform/tools`.

## web, the rest

- [x] **T38: Home**
  Spec: 7 (Shell, Home). Model: `claude-fable-5-2`, high. Depends: T34.
  Files: `web/src/routes/home.tsx`, `web/src/components/shell.tsx`, `e2e/home.spec.ts`.
  Acceptance:
  - "Now" with live and waiting runs, "Agents" with trigger, next run, recent runs and average cost, "Upcoming and recent".
  - The sidebar: Home with the count of waiting runs, Usage, the agents with live state, "Start a run", the usage card.
  - Below 768 px the sidebar moves into a sheet behind a menu button, so the run view and every other screen get the full width (spec 7: the run view has a phone design, other screens stay usable). Added after T29: at 390 px the run route had about 158 px beside the 232 px sidebar.
  Verify: `bun run test:e2e -- home`, and screenshots beside the prototype.

- [x] **T39: Run feed logic**
  Spec: 5.3, 7 (Run feed). Assumptions: A9, A11. Model: `claude-sonnet-5-5`. Depends: T21.
  Files: `platform/runs/feed.ts`, `platform/runs/feed.test.ts`, `platform/http/routes/agents.ts`.
  Acceptance:
  - Three or more passed runs in a row with the same fold label fold into one entry.
  - Missed slots and queued runs are entries with their reason.
  - The counts filter the feed.
  Verify: `bun test platform/runs/feed.test.ts`.

- [x] **T40: Agent page**
  Spec: 7 (Agent). Assumption: A11. Model: `claude-fable-5-2`, high. Depends: T37, T39.
  Files: `web/src/routes/agent.tsx`, `web/src/components/runs-feed.tsx`, `web/src/components/agent-settings.tsx`, `e2e/agent.spec.ts`.
  Acceptance:
  - Runs tab: counts that filter, then a feed by day. A failed run is open with its retry button. A waiting run shows Review.
  - Settings tab: full-width cards for trigger, policy, model and budget, tools. Store tab: the keys.
  - A placeholder agent shows "not set up yet".
  Verify: `bun run test:e2e -- agent`, and screenshots beside the prototype.

- [x] **T41: Accessibility, keyboard and no blue**
  Spec: 7 (Look). Criteria: 23, 24, 25. Assumption: A8. Model: `claude-sonnet-5-5`. Depends: T29, T38, T40.
  Files: `e2e/a11y.spec.ts`, `e2e/no-blue.spec.ts`, `e2e/keyboard.spec.ts`.
  Acceptance:
  - An axe scan of each screen, in light and dark themes, finds no violation.
  - No computed colour on any screen has a blue hue, in either theme.
  - Each control works with the keyboard.
  Verify: `bun run test:e2e -- a11y no-blue keyboard`.

### Checkpoint D: every screen
- [x] `bun run check` passes. `/code-review` on the module diff, findings fixed.
- [ ] The owner compares the screens with the prototype (criterion 23).

## daily-digest

- [x] **T42: `rss.fetch`**
  Spec: 8. Plan: P7. Assumption: A1. Model: `claude-sonnet-5-5`. Depends: T37.
  Files: `agents/tools/rss.ts`, `agents/tools/rss.test.ts`, `tests/fixtures/feeds/*.xml`.
  Acceptance:
  - It reads RSS 2.0 and Atom feeds and returns items with a stable id, title, link and date.
  - It is a `read` tool and returns errors to the model as its definition says.
  Verify: `bun test agents/tools/rss.test.ts`.

- [x] **T43: `mail.send`**
  Spec: 5.6, 8. Plan: P8. Assumptions: A2. Risk: U2. Model: `claude-sonnet-5-5`. Depends: T30.
  Files: `agents/tools/mail.ts`, `agents/tools/mail.test.ts`, `tests/support/smtp.ts`.
  Acceptance:
  - It sends one mail over SMTP to the one address in the config, and to no other address.
  - The `Message-ID` comes from the run and the step. The task records what `reconcile` can check (U2).
  - A test with a local SMTP server reads the mail.
  Verify: `bun test agents/tools/mail.test.ts`.

- [x] **T44: The `daily-digest` agent**
  Spec: 8. Criterion: 26. Assumptions: A2, A3. Model: `claude-sonnet-5-5`. Depends: T21, T42, T43.
  Files: `agents/daily-digest.ts`, `agents/digest-prompt.ts`, `tests/digest.test.ts`, `tests/live/digest.live.ts`.
  Acceptance:
  - A slot gives one mail with the new items, with a local feed server and mail server. A second run sends no item again.
  - Result sentence "Digest sent, N items", fold label "digest sent".
  - The live test runs once on the API pool with a small model.
  Verify: `bun test tests/digest.test.ts && bun run test:live -- digest`.

- [x] **T45: Operator notes and the release check**
  Spec: 5.15, 16. Criteria: 1, 27, 28. Model: `claude-sonnet-5-5`. Depends: T44.
  Files: `docs/host.md`, `docs/decisions/0001-plan-decisions.md`, `docs/release.md`, `.env.example`.
  Acceptance:
  - `docs/host.md` lists what the host must provide, with no name of a machine.
  - `docs/release.md` lists the steps before a release: `bun run check`, `bun run test:live`, the phone check, and the 7-day digest check (criterion 27).
  - A check shows that the fixture agents changed no file in `platform/` or `web/` (criterion 1).
  Verify: `bun run check` with no warning (criterion 28).

## Round 4: the owner's UI picks (2026-11-28)

The owner picked these in a review of mocks. The final mock page is outside the repository. The coordinator gives its path to each child.

- [x] **T46: The agent plan share and the API cap**
  Spec: 5.10. Model: `claude-sonnet-5-5`. Depends: T33.
  Files: `platform/budget/rules.ts`, `platform/budget/enforce.ts`, `platform/budget/samples.ts`, `platform/config.ts`, `platform/http/routes/usage.ts`, `platform/http/api-types.ts`, and their tests.
  Acceptance:
  - The plan-pool runs of all agents add their `total_cost_usd` for the current 7-day window. At `AGENT_PLAN_USD_PER_WEEK` (the dollar cap that stands for 20% of the plan), no plan-pool run starts. The owner can approve a run past the cap, as at the ceiling.
  - `PLAN_CEILING` is the safety stop for the whole account, default 0.9.
  - The API-pool runs of all agents add their cost for the month. At `API_CREDIT_MONTHLY_USD` (default 100), no API-pool run starts.
  - `GET /api/usage` returns the agent plan dollars and their cap, and the API dollars and their cap.
  Verify: `bun test platform/budget platform/http`.

- [x] **T47: Machine health and schedule routes**
  Spec: 7. Model: `claude-sonnet-5-5`. Depends: T14, T21.
  Files: `platform/machine/health.ts`, `platform/http/routes/machine.ts`, `platform/http/routes/schedule.ts`, and their tests.
  Acceptance:
  - `GET /api/machine` gives CPU, memory, disk of the data folder, Postgres, live runs against the limit, the queue, uptime and the version, with 24 hours of samples for sparklines.
  - `GET /api/schedule` gives the next slot of each schedule, with the cron in words, and the missed slots. Pause, resume, skip the next slot and run now act on one schedule.
  Verify: `bun test platform/machine platform/http`.

- [x] **T48: Runs, Schedule and Machine screens**
  Spec: 7. Model: `claude-sonnet-5-5`. Depends: T38, T40, T47.
  Files: `web/src/routes/runs.tsx`, `web/src/routes/schedule.tsx`, `web/src/routes/machine.tsx`, `e2e/screens.spec.ts`.
  Acceptance:
  - Runs: the run feed of all agents, with an agent column and filters (pick 2a A).
  - Schedule: an "Up next" list with the countdown, the cron in words, pause, skip and run now, and the missed slots (pick 2b A).
  - Machine: hero cards for CPU, memory and live runs, small cards for the rest, a 24 h sparkline on each card (pick 2c A2).
  Verify: `bun run test:e2e -- screens`, and screenshots beside the mock.

- [x] **T49: One note field at an approval**
  Spec: 7. Model: `claude-sonnet-5-5`. Depends: T28.
  Files: `web/src/components/run/*`, `e2e/controls.spec.ts`.
  Acceptance: the approval card has no note field. The composer sends the note with the answer (pick 6 A).
  Verify: `bun run test:e2e -- controls`.

Changes to open tasks from the same review:
- T34: no sidebar card. The Usage row of the sidebar shows a ring with the percent of the agent plan cap, with the details on hover (pick 1 B). The screen shows the agent plan dollars against their cap, the API dollars against $100, and the safety stop.
- T38: the sidebar items are Home, Runs, Schedule, Machine and Usage, then the agents. A "Search ⌘K" row sits at the top, in the style of the shadcn sidebar blocks. A 28 px plus button by the logo opens the start dialog at once, with no popover. The N key does the same when no field has focus. ⌘K opens a command menu with "Start a run", "Go to" and "Recent runs" (picks 2 C, 4 A2-a).
- T40: the Source tab stays read only. The Source view does not wrap lines (pick 6 B).

### Checkpoint E: V1 complete
- [ ] All criteria of spec 15 have a passing test or a named manual check. The owner deploys from `main` after merge. The 7-day digest run starts.
