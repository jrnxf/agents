# The plan limits of the runner

Wave 4. Spec: [more drivers](../spec.md), sections 5.8 and 7.4.

Status: built on the branch `feat/runner-limits`. The PR waits for PR 559.

## What

1. The `PlanLimits` shape of spec section 5.8 as a zod schema in `chat/protocol/`.
2. `runner/limits/`: the latest windows of each provider, in memory. `GET /v1/limits` in `runner/server/server.ts` serves them.
3. Codex: the rate limits of the probe (issue 05), and each `account/rateLimits/updated` of a Codex process. The 300-minute window is `five_hour` ("5h"), the 10080-minute window is `seven_day` ("Week"). `usedPercent / 100` is the utilization. The status is `rejected` at 100% or more, `allowed_warning` at 90% or more, else `allowed`. A window of another length gets `window` as its length in minutes, such as `"1440m"` (spec section 5.8).
4. Claude: the Claude driver hands each rate limit of the stream to `runner/limits/`, with its status. The runner does not call the experimental usage call of the SDK.
5. Each `account/rateLimits/updated` in a Codex turn also writes one `rate_limit.sample` for each window into the thread log, as the Claude mapper does (`chat/server/mapper.ts`, `onRateLimit`).

## Why

The app shows the plan limits of the Mac with no hub. Codex gives its limits with no turn. The 90% is the point where Codex CLI offers a switch to another model (spec section 2.2).

## Acceptance check

- On this Mac, `GET /v1/limits` lists the Codex 5h and weekly windows after a start of the runner, with no turn.
- After one Claude turn, it lists the Claude windows of that turn.
- A Codex turn writes `rate_limit.sample` lines that pass the schema.
- `bun preflight` passes.

## Tests

1. "a Codex window at 95% shows as allowed"
2. "the Claude limits of the last turn are lost when a Codex turn updates its own"

## Dependencies

Issues 05 and 06.

## Changes to the plan

- `GET /v1/limits` answers `{ limits: PlanLimits[] }`, the same shape as `{ providers }` of `GET /v1/providers`. It lists only the providers with a reading, so ACP gives no entry. `limitsAnswerSchema` in `chat/protocol/limits.ts` reads it.
- Each read of `GET /v1/limits` asks the Codex probe of the provider list. The probe keeps its answer for 10m, so a read after that probes again and the Codex windows stay fresh with no turn.
- A reading keeps each window by its name. A provider keeps the windows that a reading does not name: Codex sends sparse updates (a null window keeps its last value), and a Claude turn names one window for each rate limit event.
- Codex: the runner keeps only the bucket `codex`, which is the one bucket that `account/rateLimits/read` gives on this Mac. An update of another bucket (another `limitId`) has its own windows, so it stays out of the plan limits and writes no sample.
- A window with no length, no reset time, no utilization, or (for Claude) a status that is not one of the three, stays out: `PlanLimits` needs each of them.
- Labels past the spec: `seven_day_opus` is "Opus week" and `seven_day_sonnet` is "Sonnet week". Another Claude window has its name as its label.
- The real check on this Mac: one Claude turn gave only the `seven_day` window, as the host data showed (spec section 2.4). So the Claude 5h window of a claude.ai sign-in stays not measured.
