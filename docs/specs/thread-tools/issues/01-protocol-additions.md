# The protocol additions

Status: open.

Wave 1. Spec: [tools for threads](../spec.md), sections 5.8, 5.9 and 5.11.

## What

1. `thread.create` gets an optional `parent` and an optional `from`. `message.send` gets an optional `from`. The shape of `from`: `{ kind: "thread", thread, toolUseId }` or `{ kind: "watch", repository, number }`.
2. `user.message` gets an optional `from`, in the same shape.
3. A new event `pr.link`: `{ repository, number, url, title, by }`, with `by` of `tool` or `branch`.
4. New commands `pr.merge` (`when`: `now`, `green` or `off`), `pr.ready` and `pr.fix` (`on`: a boolean). Each holds the thread, the repository and the number.
5. Move `PullRequestView` from `chat/client/owner-label.ts` to the protocol. Add `url`, `draft`, `repository` and `autoFix`. The summary gets an optional `pullRequests` list of it. `chat/client/owner-label.ts` imports it from the protocol.
6. `GET /v1/info` gets an optional `github`: `signed_in` or `signed_out`.
7. The schema of the runner settings path: `GET /v1/settings` answers `{ autoFix: boolean }`, and `PATCH /v1/settings` takes a part of it. Only the schema here. Issue 07 serves it.
8. The protocol spec lists each addition under its section.

## Why

Each later issue of this spec reads or writes one of these fields. The protocol rules make a wire field hard to take back, so they land first, in one review, before any code depends on them. All of them are optional, so an old reader skips them (protocol rule 7).

## Acceptance check

- An old summary, command and `user.message` with none of the new fields still parse.
- The fixtures of `chat/protocol` round-trip with each new field set.
- The panel still builds: `PullRequestView` comes from the protocol, and the fixture source of the panel still fills it.
- `bun preflight` passes.

## Tests

1. "a summary from an older runner with no pullRequests fails to parse"

## Files

`chat/protocol/commands.ts`, `chat/protocol/schema.ts`, `chat/protocol/events.ts`, `chat/protocol/thread.ts`, a new `chat/protocol/settings.ts`, `chat/client/owner-label.ts`, `docs/specs/thread-protocol/spec.md`. The other build of the Mac app does not touch these files now.

## Dependencies

None.
