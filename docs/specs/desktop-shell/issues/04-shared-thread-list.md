# The shared thread list

Wave 1. Spec: [the desktop shell](../spec.md), sections 5.9, 5.22 and 5.23. Decision: [0008](../../../decisions/0008-two-uis-on-one-core.md).

## What

All of it in `chat/client`, with no DOM, no Electron and no `EventSource`.

1. The source list: each source with its base URL, its kind and versions from `/v1/info`, and its connection state.
2. The joined list: the summaries of each source (`GET /v1/threads`, then `GET /v1/threads/events`), joined by thread id. For a thread of the own runner, the runner wins over the copy. Archived threads, and done or denied threads, leave the visible list.
3. The groups by the repository of the place, with a count for each.
4. The counts of the top line: open, needs you, working. "New" is left out until the seen mark is in the summary (gap).
5. The seen mark: the larger of the two sources, written with `PUT /v1/threads/:thread/seen` when a thread opens.
6. The row view model: a pure function from a summary and, for a "needs you" row, the state of the thread. It gives the label with its age, the owner (`you`, `agent`, `ci`, `ready`, `none`), the text and the buttons of the table of section 5.9. Each input that is a gap is an optional field. When it is absent, the function gives the fallback of section 5.24.
7. The search over the summaries: title, repository, branch, agent.
8. A fake source with fixture summaries, with every gap field filled, so the screens can draw the full row.

## Why

The phone shows the same list, the same count and the same three parts (decision 0008). If this logic lived in `web/`, the phone build would copy it.

## Acceptance check

- A test joins a runner list and a hub list with one shared thread. The joined list holds it once, from the runner.
- The row view model gives the owner and buttons of each row of the table of section 5.9 from the fixtures.
- With a gap field absent, the row view model gives the fallback, not an error.
- `chat/client` has no import of `react-dom`, `electron` or `EventSource` (the lint wall).
- `bun preflight` passes.

## Tests

1. "a thread shows twice when the hub and the runner both list it"
2. "the needs-you count differs from the rows in the filter"
3. "a row with no pull request data throws"

## Dependencies

None.
