# The protocol additions

Status: built in PR 509.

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

1. "a summary from an older runner still parses without pullRequests"
2. "a summary keeps the thread when a newer runner sends unfamiliar pull request values"

## Files

`chat/protocol/commands.ts`, `chat/protocol/schema.ts`, `chat/protocol/events.ts`, `chat/protocol/thread.ts`, a new `chat/protocol/settings.ts`, `chat/client/owner-label.ts`, `docs/specs/thread-protocol/spec.md`. The other build of the Mac app does not touch these files now.

## Dependencies

None.

## Changes in the build

- The commands `pr.merge`, `pr.ready` and `pr.fix` have their own schema, `prCommandSchema`. They are not in `commandSchema`: no runner runs them yet, and a runner of today gives each one a refused receipt (`command_unknown`). The task that adds their handler moves them in.
- `url`, `draft`, `repository` and `autoFix` of `PullRequestView` are optional, as each new field is (protocol rule 7). A reader treats an unfamiliar value in a required list field as `unknown` and in an optional one as absent. The same rule gives `unknown` for an unfamiliar `by` on `pr.link`.
- `github` of `GET /v1/info` takes any text, so a later value breaks no reader. `githubSignInOf` reads it, and gives `unknown` for a value that it does not know.
- `from` passes with a kind that a reader does not know. A known kind must fit its shape.
- `pr.link` is a thread event in `chat/protocol/schema.ts`, beside `thread.start`. `chat/protocol/events.ts` holds the run events, so it did not change.
- More files: `chat/protocol/session.ts` (the type of `user.message`), `chat/protocol/version.ts` (`github`), `chat/client/threads/gaps.ts` (its `pullRequests` takes the wire type), the fixtures and their test. A test now checks that each valid fixture comes back from its parse equal to itself.
- PR 500 of the other build merged first, as the plan asked.
- Owner pick 2 of the build plan: `thread.create` gets an optional `title`, which the runner copies to `thread.start`. The tool `thread.start` sends it, so a crash cannot leave a child with no title.
- Owner pick 3 is built. A draft in `session.queued` accepts the same optional `from` as `user.message`, including a kind from a newer runner.
- Owner pick 4 of the build plan: `by` of `pr.link` is `open`, `link` or `branch`, not `tool` or `branch`. So the log tells a pull request that the thread opened from one that it only linked.
- Owner pick 5 of the build plan: `PullRequestView` gets an optional `mergeWhenGreenBy`, `github` or `runner`, beside the boolean `mergeWhenGreen`. So the card says "Merges when green on this Mac" only when the runner holds the mark.
- Owner pick 6 of the build plan: `PullRequestView` gets optional `merge` (`clean`, `blocked`, `conflicts` or `unknown`), `review` (`approved`, `changes_requested`, `required`, or null) and `head` (the commit). `pr.merge` gets an optional `head`. The command checks for 40 or 64 hex digits (`commitShaSchema`). The view accepts any string.
- Owner pick 7 of the build plan: `github` of `GET /v1/info` gets a third value, `missing`: the runner finds no `gh`. So the panel does not ask the owner to sign in with a tool that is not there.
- Owner pick 10 is built. The runner fills the optional `turn` in the summary while a turn is active. The panel can name that turn in `turn.cancel`. A runner test checks that Stop from an old summary leaves the next turn running.
