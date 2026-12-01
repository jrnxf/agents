# Task log

One line for each finished task (runbook section 7).

| Task | Model | Effort | Wall-clock minutes | Passed at first try | Second try model |
|---|---|---|---|---|---|
| C1 | `claude-sonnet-5-5` | default | 7 | yes | none |
| C1b | `claude-sonnet-5-5` | default | 10 | yes | none |
| C1c | `claude-sonnet-5-5` | default | 4 | yes | none |
| C2 | `claude-sonnet-5-5` | default | 6 | yes | none |
| C4 page | `claude-sonnet-5-5` | default | 8 | yes | none |
| T01 | `claude-sonnet-5-5` | default | 1 | yes | none |
| T02 | `claude-sonnet-5-5` | default | 2 | yes | none |
| T03 | `claude-sonnet-5-5` | default | 2 | yes | none |
| T04 | `claude-sonnet-5-5` | default | 1 | yes | none |
| T05 | `claude-sonnet-5-5` | default | 3 | yes | none |
| T06 | `claude-sonnet-5-5` | default | 2 | yes | none |
| T07 | `claude-opus-5-5` | high | 8 | yes | none |
| T08 | `claude-opus-5-5` | high | 19 | yes | none |
| T09 | `claude-opus-5-5` | high | 13 | yes | none |
| T10 | `claude-opus-5-5` | high | 19 | yes | none |
| T11 | `claude-opus-5-5` | high | 12 | yes | none |
| T12 | `claude-sonnet-5-5` | default | 3 | yes | none |
| T13 | `claude-sonnet-5-5` | default | 4 | yes | none |
| T14 | `claude-sonnet-5-5` | default | 10 | yes | none |
| T15 | `claude-sonnet-5-5` | default | 5 | yes | none |
| T16 | `claude-sonnet-5-5` | default | 4 | yes | none |
| T17 | `claude-sonnet-5-5` | default | 12 | yes | none |
| T18 | `claude-fable-5-2` | high | 29 | yes | none |
| T19 | `claude-sonnet-5-5` | default | 10 | no | claude-sonnet-5-5 |
| T20 | `claude-sonnet-5-5` | default | 4 | yes | none |
| T21 | `claude-sonnet-5-5` | default | 18 | no | claude-sonnet-5-5 |
| T22 | `claude-sonnet-5-5` | default | 5 | yes | none |
| T23 | `claude-sonnet-5-5` | default | 12 | no | claude-sonnet-5-5 |
| T24 | `claude-sonnet-5-5` | default | 7 | yes | none |
| T25 | `claude-opus-5-5` | high | 36 | yes | none |
| T26 | `claude-opus-5-5` | high | 43 | yes | none |
| T27 | `claude-opus-5-5` | high | 27 | yes | none |
| T28 | `claude-fable-5-2` | high | 31 | yes | none |
| T29 | `claude-fable-5-2` | high | 15 | yes | none |
| T30 | `claude-opus-5-5` | high | 28 | yes | none |
| T31 | `claude-opus-5-5` | high | 29 | yes | none |
| T32 | `claude-opus-5-5` | high | 11 | yes | none |
| T33 | `opus` | high | 35 | yes | none |
| T37 | `claude-sonnet-5-5` | default | 25 | yes | none |
| T39 | `claude-sonnet-5-5` | default | 8 | yes | none |
| T42 | `claude-sonnet-5-5` | default | 5 | yes | none |
| T43 | `claude-sonnet-5-5` | default | 5 | yes | none |
| T44 | `sonnet` | default | 8 | yes | none |
| T45 | `sonnet` | default | 10 | yes | none |
| T46 | `sonnet` | default | 6 | yes | none |
| T34 | `sonnet` | default | 7 | yes | none |
| T47 | `sonnet` | default | 23 | yes | none |
| T38 | `fable` | high | 26 | yes | none |
| T40 | `fable` | high | 14 (second run; the first run was stopped and not timed) | yes | none |
| T35 | `sonnet` | default | 10 | yes | none |
| T36 | `sonnet` | default | 9 | yes | none |
| T48 | `sonnet+fable` | medium+high | 66 | yes | none |
| T49 | `sonnet` | medium | 9 | yes | none |
- Checkpoint notify: /code-review high found 10, 2 already fixed, 8 fixed by sonnet (9 min). check: 1219 unit, 89 e2e.
- Checkpoint budget: /code-review high found 10, all fixed by sonnet (12 min). check: 1228 unit, 91 e2e.
| T41 | `sonnet` | medium | 53 | yes | none |
- Checkpoint D: /code-review high found 10, all fixed by sonnet (45 min), plus 3 flaky tests. check: 1250 unit, 243 e2e. Criterion 23 waits for the owner.
- Event watcher build (M2), wave 1: 5 tasks at the same time, each in its own worktree. Combined check on build/m2: 1134 unit, 180 e2e.
| M2 the relay Worker task | `claude-sonnet-5-5` | default | 16 | yes | none |
| M2 the notify task | `claude-sonnet-5-5` | default | 17 | yes | none |
| M2 the fixtures task | `claude-sonnet-5-5` | default | 18 | yes | none |
| M2 the receive steps task | `claude-sonnet-5-5` | default | 19 | yes | none |
| M2 the config task (the `.env.example` lines wait for the owner: the file is closed to agents) | `claude-sonnet-5-5` | default | 23 | yes | none |
- M2 wave 1 note: with 5 checks at the same time (load 22 to 29 on 12 cores), 3 children saw a first check fail in database tests (initdb past the hook timeout, schedule real-queue group). Each passed on a second run with no change.
- Event watcher build (M2), wave 2: 3 tasks at the same time. Combined check on build/m2: 1164 unit, 180 e2e.
| M2 the puller task | `claude-opus-5-5` | high | 20 | yes | none |
| M2 the App token task | `claude-sonnet-5-5` | default | 14 | yes | none |
| M2 the Cloudflare build log task | `claude-sonnet-5-5` | default | 12 | yes | none |
- M2 wave 2 note: the puller adds a database probe before the next pull after an error, because a doubling back-off alone used about 6 attempts in a 10-minute outage and the queue drops a message after 3. A missing tool credential does not fail a run at its start yet (spec 5.7): the agent task takes it.
- Event watcher build (M2), wave 3: 2 tasks at the same time, then the trigger review fixes. Combined check on build/m2: 1221 unit, 180 e2e.
| M2 the check tools task | `claude-sonnet-5-5` | default | 10 | yes | none |
| M2 the log and diff tools task | `claude-sonnet-5-5` | default | 14 | yes | none |
| M2 the trigger review fixes | `claude-sonnet-5-5` | default | 17 | yes | none |
- M2 trigger checkpoint: `/code-review` found 8 issues. 6 are fixed. The fixed header names of the relay go to the agent task and the operator notes. An unauthorized rejection is acknowledged and lost, as spec 5.2 says.
- M2 spec drift from the review fixes, for the spec edits: a busy retry waits for the claim expiry plus 30 s (330 s, not 5 s), the puller delay doubles only after a failed probe or a refused API call, a message that fails on its last attempt sends one notice, a refused acknowledge has its own notices, and the select failure log has the error name only.
- M2 open from the review fixes: the receive error log and `lastError` can still quote the body, a busy answer on the last attempt is lost with no notice, and the Cloudflare pages disagree on when a pull consumer deletes a message (a live check settles it).
- Event watcher build (M2), github checkpoint: `/code-review` found 3 important issues and 7 small ones, all handled. Combined check on build/m2: 1232 unit, 180 e2e.
| M2 the github review fixes | `claude-sonnet-5-5` | default | 17 | yes | none |
- M2 github review: `github.history` follows only the first parent, a 401 drops a kept token and retries once (a 403 does not), and the diff keeps its "newest commit" note because the GitHub docs say the last listed commit is the newest when no `page` is sent. One shared client and one 30 000 cut helper serve all the tools.
- M2 spec drift from the github fixes, for the spec edits: 5.4 (a 401 drops the token), 6.2 (history counts first-parent commits only, `cloudflare.build_log` removes control codes, `github.suite` counts `cancelled`, `startup_failure` and `action_required` as failed). A run still starts only on `failure` or `timed_out`.
- M2 Relay card decision: the owner picked B2a on 2026-12-01 from a mock with 3 rounds of notes. A card 2 columns wide with one bar split by outcome: normal outcomes in grey, problems (rejected, busy, error) in amber, and the last error under a rule.
| M2 the Relay card task | `claude-fable-5-2` | high | 11 | yes | none |
- M2 Relay card: built as B2a, with these choices the mock left open. The error line reads "Last error, 3m ago: <text>" and is amber only while a refusal goes on or the error is under 1h old. A bar segment is at least 4px wide. With no messages, the bar is empty and reads "None yet". The API sends `relay: { status: "off" }` when the service has no relay settings.
- Two test flaws fixed on build/m2, each in its own commit: a budget test whose recording held a 7-day window that reset at 2026-12-01 14:00 UTC (d080057), and a one-shot read of the counts in `e2e/agent.spec.ts` (f1e4bb7).
| M2 the agent task | `claude-sonnet-5-5` | default | 21 | yes | none |
- M2 agent task: the agent runs on Haiku in the api pool, with the 4 GitHub tools, the Cloudflare build log tool and kv. `loadRegistry` now skips `-event.ts` files. Open for the review: the result check lets the model set `notify` apart from the fold label; a missing credential does not fail the run at the start (spec 5.7); the prompt cannot name its run number, as `PromptContext` holds only `now` and `input`; spec 7.1 leaves out the Cloudflare build log tool and the import of `watcherTitle`.
| M2 the initdb flake fix | `claude-sonnet-5-5` | default | 22 | yes | none |
- M2 initdb flake: at a hook timeout, bun signals the spawnSync child once, and initdb traps SIGTERM, so a stalled initdb blocked the hook. Each Postgres step in `tests/support/postgres.ts` now has its own time limit with SIGKILL and an error that names the step. The stall itself was very likely memory throttling of the shared agent slice when several full checks ran at once (not proven).
| M2 review of `event-watcher` | `claude-opus-5-5` | high | 13 | yes | none |
- M2 event-watcher review: 4 fixes. The fold label decides `notify` (a zod `overwrite`, not a refine, so a wrong pair still folds and pushes right). The prompt gets the run number (`PromptContext.runNumber`, and a title gets `TitleContext`). The zero commit of a new branch maps to no commit before. A busy answer on the last attempt sends the last-attempt notice. Combined check on build/m2: 1241 unit, 180 e2e. Open for the owner: the credential start task, one live run per agent, "fixed since" on the head only, and the `startup_failure` and `action_required` conclusions.
| M2 the operator notes task | `claude-sonnet-5-5` | default | 21 | yes | none |
- M2 operator notes: `docs/host.md` has the relay setup, the GitHub App setup, the redelivery steps and the rate limiting rule. `docs/criteria.md` maps criteria 50 to 68: 51, 52 and 67 are manual checks only, 53, 55 and 63 have partial tests, and 61 and 65 rest on recorded data. The env key names come from `platform/config.ts`. Nobody compared them with `.env.example`. Combined check on build/m2: 1241 unit, 180 e2e.
| M2 the check-script and log fixes | `claude-sonnet-5-5` | default | 24 | yes | none |
- M2 check-script fixes: the public path check expects 404 on the relay route and 404 or 521 to 523 outside it (statuses not confirmed on a real run). The delivery check prints the numeric id for `--redeliver`. Each receive outcome writes `Delivery: agent <id>, id <delivery id>, outcome <outcome>.`, with ids in a safe shape only. Open: criterion 51 expects a 404 on each UI and API path, which the route does not cover, and criterion 52 stays manual. Spec 2.1 still lists the public path check as "Written, not run".
- M4 below. Its task ids repeat those of V1 above, so each line starts with "M4". Minutes come from the thread run times.
| M4 T01 | `claude-opus-5-5` | high | not timed (built in the plan thread) | yes | none |
| M4 T02 | `claude-opus-5-5` | high | 17 | yes | none |
| M4 T03 | `claude-sonnet-5-5` | default | 15 | yes | none |
| M4 T04 | `claude-sonnet-5-5` (the task line says `claude-opus-5-5`) | default | 35 | yes | none |
| M4 T05, the decision record only | `claude-opus-5-5` | high | 6 | yes | none |
| M4 T05, the proxy code | `claude-opus-5-5` | high | 19 | yes | none |
| M4 the Schedule toast fix, outside the task list | `claude-sonnet-5-5` | medium | about 7 | yes | none |
| M4 checkpoint: sandbox, the review fixes | `claude-opus-5-5` | high | about 15 | yes | none |
