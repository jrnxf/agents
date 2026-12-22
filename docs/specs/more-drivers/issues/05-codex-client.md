# The Codex app-server client

Status: built in PR 541.

Wave 2. Spec: [more drivers](../spec.md), sections 2.2, 5.7 and 7.1.

## What

1. `runner/drivers/codex/rpc.ts`: a JSON-RPC client over the stdio of a `codex app-server` process. It sends requests, routes answers by id, hands notifications and server requests to a handler, and fails each open request when the process exits.
2. `runner/drivers/codex/schema.ts`: loose zod schemas for the messages that the driver reads, written from the TS bindings of `codex app-server generate-ts`. Keep the version of the CLI that the bindings came from in a comment, and the lowest version that the driver supports in a constant. A message that does not parse is skipped and logged one time per kind (spec rule 4).
3. Spawn the process in a process group of its own, as the Claude driver does (`runner/drivers/claude/process.ts`).
4. Codex in `runner/providers/`: a short-lived probe that calls `initialize`, `account/read`, `model/list` and `account/rateLimits/read`, then ends the process. Keep the answer for 10m. No `codex` on the `PATH`, a CLI below the lowest version, or no account each give a provider that is not ready, with the line of spec section 5.2. Leave out a model with `hidden: true`. The modes are the three presets of spec section 5.2. Keep the rate limits of the probe for issue 08.
5. A fake app-server for the tests: a script of JSON lines in `runner/drivers/codex/fake-app-server.ts`.

## Implementation notes

- The minimum is 0.167.1, the CLI used to generate and check the bindings. The probe has a 5s deadline. A missing CLI shows “Install Codex CLI, then run `codex login` in a terminal.” A provider that needs no OpenAI account can run without one. A failed limits read leaves the models available.
- Stored threads whose provider is missing or unavailable load as failed with a reason. The runner still ends a leftover process and serves other threads.
- The thread tool uses the existing six Claude ranks across providers. Codex Read Only, Default and Full Access match Plan, Accept edits and Bypass permissions. Default can write in the workspace. Issue 06 adds the first real cross-provider send.

## Why

The driver (issue 06) and the provider list both talk to Codex through app-server, the transport that the owner picked. A probe apart from the process of a thread is what T3 Code does (spec section 2.5).

## Acceptance check

- `GET /v1/providers` on this Mac lists Codex with the models of `model/list`, with their efforts.
- With `codex` not on the `PATH`, Codex shows "not ready" with its line.
- A message of an unknown method writes one log line and no error.
- No probe process is left after the probe.
- `bun preflight` passes.

## Tests

1. "an open request hangs after the Codex process exits"
2. "a Codex CLI older than the driver supports shows as ready"
3. "a stored thread of an unknown provider stops the runner start"

## Dependencies

Issue 01.
