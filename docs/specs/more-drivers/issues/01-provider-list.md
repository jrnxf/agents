# The provider list

Status: built in PR 524.

Wave 1. Spec: [more drivers](../spec.md), sections 5.1, 5.7 and 7.3.

## What

1. The `ProviderInfo` shape of spec section 5.7 as a zod schema in `chat/protocol/`, with its type from the schema. Export it from `chat/protocol/index.ts`.
2. `runner/providers/`: a list of providers. It holds Claude only in this issue: the models of `runner/drivers/claude/choices.ts`, each with the efforts `low`, `medium`, `high`, `xhigh` and `max`, and the modes and the default mode of the Claude driver. Claude is ready when the `claude` CLI exists on the `PATH` of the runner. Else `reason` is "Install Claude Code, then run `claude` in a terminal to sign in."
3. `GET /v1/providers` in `runner/server/server.ts`. Add the path to the read list of the server, as the other `/v1/` reads are.
4. `makeDriver` in `runner/main.ts` picks the driver by the `provider` of the thread. An unknown provider fails `thread.create` with a refusal that names it.
5. `chat/client/providers.ts` reads the providers from the source in place of `CLAUDE_PROVIDER`. A source with no such path (an older runner) gives the Claude entry of today, so the app works against it. The fake source (`web/src/api/fake-source/`) serves the path.
6. The new thread screen (`web/src/routes/protocol-new-thread.tsx`, `chat/client/new-thread.ts`) lists each provider. A provider that is not ready shows its `reason` under the pick, and the start button stays off for it.

The response is `{ providers: ProviderInfo[] }`. Claude defaults to the empty model value, which lets the CLI choose. An older runner that answers 404 keeps the previous Opus pick. The provider has its own pick because providers can share a model value, including the empty default.

## Why

The new thread screen needs the models and the modes before a thread exists. The runner knows what is installed and signed in. Codex (issue 05) and ACP agents (issue 11) join the same list.

## Acceptance check

- `GET /v1/providers` on a runner gives Claude with its models, efforts and modes, and each entry passes the schema.
- With no `claude` on the `PATH`, the Claude entry is not ready and the new thread screen shows the line.
- The app still starts a Claude thread against a runner that has no `/v1/providers`.
- `bun preflight` passes.

## Tests

1. "a thread of a provider that the runner does not know starts a Claude turn"
2. "the new thread screen offers a provider that is not installed"

## Dependencies

None.
