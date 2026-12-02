# Implementation plan: Agents Platform V1

Source spec: `SPEC.md` (approved for now on 2026-11-27).
Task list: `tasks/todo.md`. Runbook: `tasks/coordinator.md`. M4: section "M4" at the end, and `tasks/m4-todo.md`.

## Overview

V1 builds the platform and the `daily-digest` agent, in the module order of spec 5.2. Four checks come first, because their results can change the design. Each module is a set of thin slices. Each slice has a test first, and leaves `bun run check` green. The fake runner makes every test below the live level free and repeatable.

## Decisions this plan makes

The spec leaves these to the plan phase. Each one is open to the owner at Gate 1.

| # | Decision | Reason (data) |
|---|---|---|
| P1 | One `package.json` at the root. `web/` has its own Vite config and `tsconfig`. The root `tsconfig.json` references `platform` and `web` | One `bun install` and one `bun run check`. The web code imports only types from `platform/http/api-types.ts`, with `import type`, so no server code reaches the browser |
| P2 | Migration tool: `node-pg-migrate` 9.0.0 with plain SQL migration files in `platform/db/migrations/` | It uses `pg`, which the stack already has. 1.40 M downloads a week, last release 2026-07-17. `graphile-migrate` had its last release in 2022. No test shows that it runs on Bun: task T03 checks it first, and falls back to a 50-line runner of ordered SQL files if it fails. T03 result: it runs on Bun 1.4.3 with plain `.sql` files (`-- Up Migration` marker), so no fallback runner |
| P3 | Each module adds its own tables in its own migration. No big schema task | Vertical slices. The schema is free to change before the first release (spec 14) |
| P4 | Integration tests start a throwaway PostgreSQL 17 cluster with `initdb` in a temp folder, and stop it at the end | No database service on the development machine is needed or changed. The binaries come from `PATH`, or from `PG_BIN` |
| P5 | Schedules: each schedule registers one UTC cron line in graphile-worker, with `fill` equal to its catch-up window. The line fires at each candidate minute (the minute field of the local expression, every hour, when the time zone has only whole-hour offsets, else every minute). The task matches the slot in the agent time zone with `croner`, and a unique key (agent, local slot) gives one run for each slot | Spec 5.9 and T12. `croner` 11.0.1: no dependencies, time zone support, 15.7 M downloads a week. `cron-parser` needs `luxon` |
| P6 | Routes in the UI are code-based TanStack Router routes. No router plugin | Six screens. One dependency fewer |
| P7 | Feeds: `feedsmith` 3.1.0 parses RSS and Atom | A parser for feeds, typed, release 2026-11-18, 145 k downloads a week. It depends on `fast-xml-parser`. `rss-parser` had its last release in 2023 |
| P8 | Mail: `nodemailer` 10.6.1 over SMTP. Tests use `smtp-server` 3.21.7 as a local mail server | Assumption A2. 39 M and 1.3 M downloads a week, same author |
| P9 | Build branch: `build/v1`. One commit for each task, in the style of the repository | Runbook 5. Nothing goes on `main` |
| P10 | No CI configuration in V1 | Spec 14 makes CI an "ask first" item. `bun run check` runs before each commit |

## Dependencies

Every item is new, so each one is an "ask first" item of spec 14. Versions are the current releases on 2026-11-27, pinned exactly in `package.json`. The UI rows are the versions of the prototype lockfile.

Runtime, service:

| Package | Version | Why |
|---|---|---|
| `@anthropic-ai/claude-agent-sdk` | 0.3.332 | Agent loop. Spec 9 |
| `@anthropic-ai/sdk` | 1.14.0 | Peer dependency of the Agent SDK (`>=0.93.0`) |
| `@modelcontextprotocol/sdk` | 1.32.2 | Peer dependency of the Agent SDK (`^1.29.0`) |
| `zod` | 4.6.7 | Validation. Peer of the Agent SDK |
| `pg` | 8.23.1 | Database client |
| `graphile-worker` | 0.18.0 | Queue and cron |
| `node-pg-migrate` | 9.0.0 | Migrations (P2) |
| `croner` | 11.0.1 | Slot matching in a time zone (P5) |
| `web-push` | 4.0.0 | Web Push |
| `feedsmith` | 3.1.0 | Feed parsing (P7) |
| `nodemailer` | 10.6.1 | Mail (P8) |

Runtime, UI (from the prototype):

| Package | Version |
|---|---|
| `react`, `react-dom` | 19.3.1 |
| `@tanstack/react-router` | 1.170.46 |
| `@tanstack/react-query` | 5.108.4 |
| `@base-ui/react` | 1.9.0 |
| `@shadcn/react` | 0.3.1 |
| `cn` | 0.5.2 |
| `class-variance-authority` | 0.7.1 |
| `lucide-react` | 1.82.0 |
| `shiki` | 4.6.0 |
| `@fontsource-variable/geist`, `@fontsource-variable/geist-mono` | 5.3.0 |
| `tailwindcss`, `@tailwindcss/vite` | 4.3.5 |
| `tw-animate-css` | 1.4.0 |

Development:

| Package | Version | Why |
|---|---|---|
| `typescript` | 6.0.3 | Spec 9 says 6.0. 7.0.2 exists and is not proposed |
| `@types/bun` | 1.4.5 | Types for the service |
| `@types/pg`, `@types/nodemailer`, `@types/web-push` | 8.23.1, 8.0.2, 3.6.4 | `web-push` 4.0.0 ships no types |
| `@types/react`, `@types/react-dom` | 19.3.3, 19.3.0 | |
| `vite` | 8.4.0 | |
| `@vitejs/plugin-react` | 6.3.0 | |
| `shadcn` | 4.23.1 | The CLI for registry items. Prototype |
| `eslint`, `@eslint/js` | 10.16.0, 10.0.1 | |
| `typescript-eslint` | 8.74.0 | |
| `eslint-plugin-react-hooks`, `eslint-plugin-react-refresh`, `globals` | 7.1.1, 0.5.8, 17.14.0 | Prototype |
| `prettier`, `prettier-plugin-tailwindcss` | 3.10.1, 0.8.1 | |
| `@playwright/test` | 1.65.1 | Browser tests (A8) |
| `@axe-core/playwright` | 4.14.1 | Accessibility scan (criterion 25) |
| `smtp-server` | 3.21.7 | Local mail server for the digest test (P8) |

Not taken from the prototype: `vite-plugin-singlefile` (the service serves normal built files) and `@types/node` (the service uses `@types/bun`).

Spec correction, marked for the owner: spec 9 said that `web-push` 4.0.0 is from 2026-11-10. The registry says 2026-11-06. The spec now says 2026-11-06.

The Pushover fallback (R12) adds no dependency: it is one HTTP POST with `fetch`.

## Spec changes in this phase

| Change | Source |
|---|---|
| 5.12: callers send through one channel interface (title, body, URL). Web Push is the first channel | Owner, 2026-11-27 |
| 19 R12 and 17 O2: Pushover is the fallback if R12 fails, not ntfy | Owner, 2026-11-27 |
| 16: a native iOS companion app is out of scope, with its own delta spec after V1 | Owner, 2026-11-27 |
| 9: the release date of `web-push` 4.0.0 | Registry, marked for the owner |
| 5.10, 19 R5 and R7: the event field `unifiedWindows`, and a per-agent budget in `total_cost_usd` for each 7-day window, picked by the owner on 2026-11-28 | Check C2, marked for the owner |
| 5.7 and 19 R2: the rule for several `ask` calls in one turn (defer all, match on resume, use each answer one time). No prompt line, picked by the owner on 2026-11-28 | Checks C1, C1b and C1c, marked for the owner |

## Prerequisites

Development machine (checked 2026-11-27):

| Need | State | For |
|---|---|---|
| Bun 1.4.3 or later | Present: 1.4.3 | All tasks |
| PostgreSQL 17 binaries (`initdb`, `pg_ctl`) | Present: 17.10. No server runs, and none is needed (P4) | T03 and every integration test |
| The Claude Code login, or a `claude setup-token` token | The login is present | `test:live`, checks C1, C2 |
| Chromium for Playwright (`bunx playwright install chromium`) | Not installed. An install on the development machine is an "ask first" item | T19 and all browser tests |
| An API key for the API pool | Not checked | Live test of an API-pool agent, before the first release |

Host (spec 5.15), before the first deploy. The owner sets it up. This repository does not change it.

| Need | State |
|---|---|
| PostgreSQL 17 | Not installed |
| Bun 1.4.3 or later | 1.4.2 |
| A systemd unit for the service | Not present. The owner writes it. `docs/host.md` (T45) lists what it must set |
| HTTPS with a certificate that the phone trusts, on the private network | Not known |
| Outbound HTTPS to the Anthropic API and to the push services | Not known |
| A database backup | Not present |
| The secrets in the environment of the service | Not present |
| A measure of the memory of one live run | First value from C2 on the development machine: 335 MiB peak for one run. Measure again on the host |

## Checks (run before the build)

| Check | Risk | Needs the owner | State |
|---|---|---|---|
| C1 | R2: defer with several tool calls in one turn. Also records R3 (`tool_deferred_unavailable`) | No | See results |
| C1b | R2: which rule keeps every approval and never runs a tool two times | No | See results |
| C1c | R2: the prompt line I with `defer` | No | Done. The owner picked no line |
| C2 | R5: which windows `rate_limit_event` carries. R7: a first sample of the utilization change during one run. Peak memory of one `claude` child process | No | Done. The owner picked the R7 method |
| C3 | R1: can a `claude setup-token` token read plan usage | Yes: the token | Waits for the owner |
| C4 | R12: Web Push on the phone of the owner, on a private-network origin. If it fails, Pushover is the fallback | Yes: the phone, and an HTTPS origin that the phone trusts | Test page ready. Waits for the owner |

The check scripts live outside this repository. Only their results go here.

### Results

Filled in as each check ends. A result that changes the design changes the spec first, and is marked for the owner.

- C1 (2026-11-27, 24 queries on haiku, about 0.01 USD, 3 runs for each scenario, two tools):
  - `defer` is not ignored with two calls in one turn. The turn ends with `tool_deferred` and no deferred tool runs.
  - The SDK keeps only the LAST deferred call. `deferred_tool_use` is one object, not a list (`sdk.d.ts`). On resume, the earlier deferred call is gone from the request. The model called it again with a new id in 6 of 6 runs. That is model behaviour, not an SDK guarantee.
  - A call that the hook allows in the same turn runs at once, and does not run again on resume (3 of 3, and the mirror order 1 of 1).
  - Deny on resume reached the model with the reason text (3 of 3).
  - The `canUseTool` fallback is serial: the second call waits until the first gets its answer. Each tool ran one time.
  - The Agent SDK has no option that turns off parallel calls. An undocumented CLI variable `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY=1` did not change the result.
  - No tool ran two times in any run. T7 (`tool_deferred_unavailable`) showed on every resume (R3).
  - Design consequence: spec 5.7 needs a rule for several `ask` calls in one turn. Check C1b tests two candidate rules.
- C1b (2026-11-27, 33 queries on haiku, about 0.015 USD, 3 runs for each rule):
  - F, "one at a time" (defer the first approval call, deny the later ones and say they wait), with two calls: each tool ran one time. It took 2 resume cycles.
  - G, the same rule with three calls: FAILED. One tool ran two times in 3 of 3 runs.
  - H, "defer all, match on resume" (store each deferred call, and on resume allow a call whose name and input equal a stored one): each tool ran one time in 3 of 3 runs, after 1 resume cycle. It depends on the model calling the dropped calls again, with the same input. It did in 3 of 3 runs.
  - I, the prompt line "Call at most one tool per message.": one call per message in 3 of 3 runs. It was tested with `allow` only, not with `defer`.
  - Decision: rule H, with each answer used one time only, plus the prompt line I. Rule F lost because G ran a tool two times. `canUseTool` alone lost because it keeps the process alive and is serial, which breaks criterion 9. Spec 5.7 and R2 now say this. The change is marked for the owner.
- C1c (2026-11-27, 16 queries on haiku, about 0.008 USD):
  - J, the prompt line I with `defer` for every call: one call per message in 3 of 3 runs. Each tool ran one time, after 3 resume cycles (one for each tool). No match on name and input was needed.
  - K, the same, but the user prompt said "in parallel": all three calls in one message in 2 of 2 runs. The direct ask beat the line. Rule H then ran each tool one time, after 1 resume cycle.
  - Consequence: rule H is needed with or without the line. The owner picked no line on 2026-11-28. For it: fewer turns that depend on the model calling a dropped call again. Against it: `auto` calls also run one at a time, and each approval of a turn becomes its own wait and its own notification.
- C2 (2026-11-27, 5 queries, about 0.009 USD):
  - R5: one `rate_limit_event` for each query, not for each turn, also in a run of 5 turns. It held one window, `seven_day`: 0.42 under `unifiedWindows.seven_day.utilization`, with a reset time in epoch seconds. `sdk.d.ts` does not list `unifiedWindows`, and the typed `utilization` was absent. The experimental usage call gave `seven_day` (43), the Fable window (47), `five_hour: null` and extra usage. It returned an old copy for up to 2.5 minutes, and a reduced answer 2 times.
  - R7: the change of the value cannot measure a run. The value moves in whole-percent steps, and it did not move in 4 runs that cost 0.0001 to 0.0086 USD. Other sessions of the owner change it too. The owner picked a per-agent budget in `total_cost_usd` for each 7-day window (2026-11-28).
  - Memory: one live run peaked at 312 to 335 MiB for the process tree: `bun` 61 to 63 MiB, and the `claude` child 250 to 272 MiB. The runs were 10 seconds or shorter.
- C3: waits for the token.
- C4: the test page is ready outside the repository (2026-11-27). `bun test`: 17 pass, 0 fail. `web-push` 4.0.0 encrypted and sent under Bun, to a local HTTPS mock push service. Two facts for T35: `web-push` 4.0.0 sends only to `https` endpoints (a test mock needs TLS), and it has only named exports (`import * as webpush`). The phone test waits for the owner.

## Order of work

```
C1 C1b C1c C2 (C3 C4 wait for the owner)
  |
foundation  T01-T06
  |
runner      T07-T11
  |
runs + web slice 1   T12-T19        <- checkpoint A: a manual run streams in the browser
  |
triggers    T20-T23
  |
controls    T24-T29                 <- checkpoint B: the four controls work
  |
resume      T30-T31                 <- checkpoint C: kill and resume
  |
budget      T32-T34
  |
notify      gate C4, then T35-T36 (channel interface, then Web Push)
  |
built-in tools T37, web rest T38-T41   <- checkpoint D: every screen
  |
daily-digest T42-T45                <- checkpoint E: V1 complete
```

Gate C4 sits before `notify`. If C4 passes, T35 builds the Web Push channel. If it fails, T35 builds the Pushover channel behind the same interface, and the owner gives the account and the token.

The tasks run one at a time, in this order. The runbook allows one child at a time, so the plan has no parallel work.

## Tasks that depend on an assumption (spec 18)

| Assumption | Tasks |
|---|---|
| A1 feeds only | T42 |
| A2 one mail over SMTP | T43, T44 |
| A3 API pool, small model | T44 |
| A4 IANA time zone and DST | T20, T21 |
| A5 default policy | T05, T26 |
| A6 single-page app, no server rendering | T12, T16 |
| A7 no login | T12 |
| A8 Playwright | T19, T41 |
| A9 look of a queued run | T39 |
| A10 notify on failure | T36 |
| A11 later agents shown as "not set up yet" | T06, T39, T40 |
| A12 a failed tool call stops the run | T13, T27 |
| A13 required `reason` field | T05, T26 |

## Risks

| Risk | Impact | Plan |
|---|---|---|
| R2 (defer with parallel calls) | High: criterion 9 | C1, C1b and C1c answered it: the rule in spec 5.7. T26 has fixture tests with two and three calls, and a live test |
| U1: how a tool handler learns its `tool_use_id`. The ledger keys on it. The `PreToolUse` hook gets the id. No test shows if the in-process MCP handler gets it | High: criterion 7 | Answered by T09: the handler gets the id in `_meta`. See "U1: the tool_use_id of a handler" below. T30 needs no pairing by hash |
| U2: `mail.send` cannot ask an SMTP server if a mail went out, so its `reconcile` has nothing to read | Medium: an unknown result asks the owner | Without `reconcile`, an unknown `write` result asks the owner (spec 5.6). T43 sets a fixed `Message-ID` from the run and step, so a repeat is visible in the mailbox. A2 decides if a better source exists |
| U3: steer with priority `next` and `forkSession` are not tested | Medium: criteria 11 and 13 | T25 and T27 start with a live test and run on Opus 5.5 |
| R6 (graphile-worker on Bun) | Medium | T21 is an integration suite on Bun: cron, catch-up, locks, shutdown |
| R7 (share of a plan window for one run) | Medium | C2: the utilization change cannot measure a run. T33 sums `total_cost_usd` for each 7-day window, the pick of the owner (2026-11-28) |
| R12 (Web Push on the phone) | Medium: criterion 22 | Gate C4. The channel interface of T35 lets Pushover replace Web Push with no change to the callers |
| U4: recorded SDK messages can hold a local path or account data | Medium: the repository must be safe to publish | T08 scrubs each recording, and a test fails on a path, an email or a UUID that is not invented |
| U5: Playwright under Bun | Low | T19 tries `bunx playwright test` first. If the runner needs Node, it says why |
| Quota | High: the run stops | No data gives the token use of one task. The runbook rule holds: read `quota-axi` before each child, and stop when the runway of a model does not reach its reset |

### U1: the tool_use_id of a handler

Answered in T09 (2026-11-28).

- Mechanism: the CLI sends `_meta: { "claudecode/toolUseId": <tool_use_id>, progressToken }` in each MCP `tools/call` request. The MCP server of the SDK gives that `_meta` to the handler as `extra._meta`. `platform/runtime/wrap-tools.ts` reads it and puts it in `toolCall.id` of the `ToolContext`.
- Evidence: one live query on `claude-haiku-5-5` cost 0.00047 USD. The model made two parallel calls of one in-process tool. For each call, the `tool_use` id of the model, the `tool_use_id` of the `PreToolUse` hook and the `_meta` id of the handler were equal. The strings of the CLI 2.1.332 binary also show the `_meta` key in the `tools/call` request.
- Tests: `platform/runtime/wrap-tools.test.ts` drives the real MCP server over an in-memory transport, with no network. It checks that the id in `_meta` reaches the handler, and that a call without the id fails the run before the handler runs.
- Watch: the key is not a public API of the SDK. The live smoke test of T11 must check that a handler gets the id of its `tool_use` block. If a later SDK drops the key, the wrapper fails each call, and the fallback is to pair hook and handler by session, tool name and a hash of the input.

## Time

No data gives the time of a task in this repository. A first guess, in agent wall-clock time with review and verify: about 30 to 45 minutes for each task, so about 25 to 35 hours for the 45 tasks and the module reviews. This does not count the waits for the owner, or the 7-day digest run of criterion 27. `tasks/log.md` records the real times.

## Gate 1 answers (2026-11-28)

The owner said: work until everything is complete, and take the recommendation where a choice would block. The owner can correct each item in the morning.

| Item | Answer | Source |
|---|---|---|
| Plan, task list, dependency list | Approved as written | Owner's instruction to proceed |
| Commit `SPEC.md` and `tasks/` | Yes, on `build/v1`. No push | Owner's instruction to proceed |
| Prompt line (C1c) | No line | Owner, on a review page |
| Plan-pool budget unit (C2) | Dollars at API prices for each 7-day window | Owner, on a review page |
| C3 (setup token) | Not run: no token file. T32 uses only `rate_limit_event` and the optional usage call, the fallback of spec R1 | Recommendation |
| C4 (the phone) | Not run. T35 builds Web Push, the V1 choice, behind the channel interface. The phone test stays open | Recommendation |
| Chromium for Playwright | Installed for T19, into the Playwright cache of the user | Recommendation: the browser tests need it |
| Assumptions A1 to A13 | Taken as written | Recommendation |
| Spec edits marked for the owner | Kept | Recommendation |

## Open questions for the owner

1. Approve the plan, the task list and the dependency list.
2. The go to commit `SPEC.md` and `tasks/` on `build/v1`.
3. The token for C3, and the phone with an HTTPS origin for C4.
4. The go to install Chromium for Playwright on the development machine.
5. Corrections to A1 to A13, first A1, A2 and A11.
6. Answered on 2026-11-28: no prompt line (C1c), and dollars at API prices for each 7-day window for a plan-pool agent (C2).
7. The spec changes marked for the owner: 5.7 and R2 (C1 to C1c), 5.10, R5 and R7 (C2), and the `web-push` date in 9.

## M4: the coding agent

Source spec: `docs/specs/m4-coding-agent.md` (draft, in review). Task list: `tasks/m4-todo.md`. Runbook: `tasks/coordinator.md`, unchanged.

V1 above is built. Its open items wait for the owner: C3, C4, criterion 23 and the 7-day digest run.

### Decisions this plan makes

| # | Decision | Reason (data) |
|---|---|---|
| M4-P1 | `bun run test:sandbox` runs in rootless Podman on the development machine for each task that touches Podman. Before a release it also runs on the host (spec 10) | The owner picked it on 2026-11-30. The build runs on the development machine, and that machine cannot reach the host |
| M4-P2 | Gates G1, G2 and G3 come before T01. G1: Podman on the development machine, with a sub-id range inside the 65 536 ids that its container maps, and linger. G2: `c8-host-sandbox.sh` passes there. G3: `bun run check` passes there | Read on 2026-11-30: Podman absent, sub-id range `100000:65536`, Bun 1.4.2 (the repository asks for 1.4.3), no PostgreSQL binaries, no `node_modules`. The host had the same sub-id trap (spec 3.1) |
| M4-P3 | C9 blocks T13 to T16 only. C10 sits after T08 and needs the go for its cost | Spec 14 S9, S10 |
| M4-P4 | The service learns the installed tools of the image from a label that `sandbox:build` writes (T03), and reads it for the Workspace card (T21) | Spec 8 leaves the choice to the plan. No check has tried it. T03 checks it with `podman image inspect` |
| M4-P5 | The egress proxy is picked in T05 by a written check of tinyproxy, Squid and Envoy against the four needs of spec 6.8. The record goes into `docs/decisions/` | Spec 6.8. No check has compared them yet |
| M4-P6 | T17 to T18 run before T20, so the UI tasks have recordings with the new tools. T19 is done | Spec 8: the owner picked the mocks on 2026-11-30 |

### Order of work

```
G1 (owner, configuration repository) -> G2 (C8 on the development machine)
G3 (installs on the development machine)              C9 (owner)
  |                                                    |
sandbox    T01 (needs G3 only), T02-T05 (need G2)      |
  |                                                    |
workspace  T06-T08, C10 (owner go), T09-T12            |
  |                                                    |
repo       T13-T16  <----------------------------------+
  |
web        T17, T18, T20-T22
  |
coding-agent T23-T26   <- checkpoint: criteria 29 to 49
  |
host: the owner deploys from main, then 3 runs of criterion 48
```

T01 can start when G3 is done, before G1 and G2. The tasks run one at a time.

### Prerequisites

Development machine (read on 2026-11-30):

| Need | State | For |
|---|---|---|
| Rootless Podman, `uidmap`, a sub-id range inside the container map, linger | Absent. The range is outside the map | G1, then T02 and later |
| Bun 1.4.3 or later | 1.4.4 (G3 done) | Every task |
| PostgreSQL 17 binaries | 17.10 (G3 done) | Every integration test |
| `bun install` | Done (G3) | Every task |
| Chromium for Playwright | Build 1255 for Playwright 1.65.1 (G3 done) | T22 and `bun run check` |
| ripgrep, git 2.54.0 | Present | T08, T13 |

Host: the host size gate is done (spec 16). The image build (T03) and the token (T16) wait for the owner.

### Time

Spec 16 gives 682 agent wall-clock minutes, about 11.4 hours, for the tasks and the reviews. G2 adds 9. The waits for the owner come on top: G1, G3, C9, the cost of C10, the scratch repository of T25, and the 3 runs of criterion 48.

### Owner answers (2026-11-30)

| Item | Answer |
|---|---|
| `tasks/m4-todo.md` and M4-P1 to M4-P6 | Approved |
| G1, Podman on the development machine | Yes. The owner makes the change in the configuration repository |
| G3, the installs on the development machine | Yes |
| The branch of the build | `build/m4` from `main` after the spec pull request merges. One commit for each task, one pull request for each module |
| `tasks/m4-todo.md` and this section in the spec pull request | Yes |
