# The plan limits of the runner

Wave 4. Spec: [more drivers](../spec.md), sections 5.8 and 7.4.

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
