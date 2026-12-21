# The shared thread list

Status: built in PR 460.

Seen marks stay on this device. The runner has no path to share them.

Wave 2. Spec: [the desktop shell](../spec.md), sections 5.4, 5.9, 5.10, 5.22 and 5.23. Decision: [0008](../../../decisions/0008-two-uis-on-one-core.md).

## What

All of it in `chat/client`, with no DOM and no Electron. The new modules (`chat/client/threads/**`) use no `EventSource`. `run-stream.ts` keeps its reader for the run page of today (spec rule 5).

1. The source list: each source with its base URL, its kind and versions from `/v1/info`, and its connection state.
2. The host-thread source of the browser build (spec section 5.4). It reads `GET /api/threads/sidebar` and `GET /api/threads` of the host, as the sidebar of today does, and maps each host thread to the shape of a summary. The spec of the hub copy replaces it with `/v1/threads` of the hub.
3. The joined list: the summaries of each source (`GET /v1/threads`, then `GET /v1/threads/events`), joined by thread id. For a thread of the own runner, the runner wins over the copy. An archived thread and a thread in the state `ended` leave the visible list.
4. The groups by the repository of the place, with a count for each.
5. The set of threads that need you: each thread for which `ownerOf` of the thread screens issue `04-owner-label.md` gives `you`. The rule, and how it works until the protocol defines the "needs you" mark, live in that issue. This issue imports the function and copies no rule. A snoozed thread leaves the set until its snooze ends (item 8).
6. The counts of the count line of the full list: open, need you (the size of that set), working (`running`). "New" is left out until the seen mark is in the summary (gap).
7. The seen mark: the larger of the two sources, written with `PUT /v1/threads/:thread/seen` when the thread view is open, the window has focus and the last entry is in view, at most once each 2s for each thread (protocol section 5.16). The seen path waits on protocol issue 09 (section 5.16). Until it exists, the core keeps a local seen mark for each device behind a storage port, and writes nothing to the source.
8. The snooze of a Mac thread (spec section 5.17): a time for each thread, kept for each device behind the storage port of item 7. A snooze ends at its time, or when a new turn starts in the thread. The snooze of a host thread comes from the host API, through the host-thread source.
9. The band model: a pure function from a summary and, for a thread that needs you, the open approval. It gives the thin row status and the band label with its age, from the table of section 5.9, and the lines of part 2. For part 3, it calls `ownerOf` and passes its output on with no filter, for every case of the owner label table and of its fallback table (thread screens spec, section 5.8). It does not build the owner label again, and it copies no table. Each input that is a gap is an optional field. When it is absent, the function gives the fallback of section 5.24. One of them is the last `result` of the thread with the `run.cancel` of its turn and the last card answer of that turn (one gap row of section 5.24). "Stopped" needs that card answer. The band model passes it to `ownerOf` when the summary carries it, so `ownerOf` can give a cut turn that waits, a failed turn in the state `idle`, and "Stopped".
10. The search over the summaries: title, repository, branch, provider, model.
11. Fixture summaries for the unit tests of this issue, with every gap field filled. They are not a fake source. The screens of issues 05 to 08 use the fake source of the thread screens (its issues 01 and 05). The tail streams of issue 07 are the one exception: they are checked on the fake runner of issue 02, which counts sockets (spec section 5.23). The screens use the fake source because `chat/client` cannot serve the screens of `web/`, and two fakes of one wire drift apart.

## Why

The phone shows the same list, the same count and the same three parts (decision 0008). If this logic lived in `web/`, the phone build would copy it. One owner label for the thread screen and the list keeps their words and their "needs you" the same.

## Acceptance check

- A test joins a runner list and a hub list with one shared thread. The joined list holds it once, from the runner.
- A test maps a fixture answer of `/api/threads` to summaries. The joined list shows each host thread once, in its repository group.
- The needs-you count equals the number of fixture threads for which `ownerOf` gives `you`.
- The band model gives the status and the label of each of the five state names of section 5.9.
- For each case of the owner label table of the thread screens spec (its section 5.8), and each row of its fallback table, part 3 of the band model equals the output of `ownerOf` for the same input. The test reuses the case inputs of the table test of the thread screens issue `04-owner-label.md`, so no table is copied. A case input that reads the last `result` goes in the summary field of that gap row.
- With a gap field absent, the band model gives the fallback, not an error.
- With no seen path on the source, opening a thread sends no `PUT`, and the local seen mark moves.
- A failed runner turn in the state `idle`, with only its summary, gives the band label "Done" and is not in the set (spec section 5.24, the state `failed`).
- A summary whose fixture carries the last `result` of a cut turn that waits gives "Needs you" with no Retry, also when its state is `failed` (thread screens spec, section 5.8).
- A Mac thread that needs you and is snoozed for 1h leaves the set and the count. It comes back when the clock passes the hour, or when a new turn starts in it.
- The new modules have no import of `react-dom` or `electron`, and no `EventSource` (the lint wall).
- `bun preflight` passes.

## Tests

1. "a thread shows twice when the hub and the runner both list it"
2. "the needs-you count differs from the rows in the filter"
3. "a row with no pull request data throws"

## Dependencies

The thread screens issue `04-owner-label.md` (`docs/specs/thread-screens/issues/`).
