# The copy routes of the hub

Status: built, on branch feat/hub-copy-routes.

Wave 3. Spec: [the hub copy and the mailbox](../spec.md), sections 5.6 (the live frames) and 5.7, decision 6.2 item 6, and "done when" item 5.

## What

The hub serves the paths of protocol section 5.11 from the copy, behind a device credential (sign-in issue 04).

1. `GET /v1/threads`: the summaries of `thread_copies` with no `gone_at`, newest `lastAt` first, 200 on a page. Each summary gets `owner` (with `owner.name` of issue 01), `mailboxWaiting` and the gap fields.
2. `GET /v1/threads/events`: the changes after a `change` cursor, then `live`. A write wakes the streams through an in-process bus. A cursor older than the oldest tombstone gets `reset`.
3. `GET /v1/threads/:thread/events`: the entries after the cursor from `thread_entries`, then each new entry, `state` and delta as it comes. `tail=<n>` and `GET …/history` read the index of the turn starts.
4. `PUT /v1/threads/:thread/seen`: the larger value wins, with `raiseSeen` of `platform/db/copy.ts`. A write that raises the mark sends a `seen` frame on the line (issue 03). A runner mark is never limited by the hub copy. Only a phone mark is.
5. Each stream joins the map from credential id to connections of the sign-in spec, so a removal closes it.
6. When the first app stream of a thread opens, this issue calls the `watch` function of issue 03 with `watched: true`. When the last one closes, it calls it with `false`. Issue 03 builds the function.

## Why

The phone and the browser read each Mac thread from the hub while the Mac sleeps (decision 0007, item 7). The hub works out the gap fields from the copy, so the phone list shows the same parts as the Mac list (decision 6.2 item 6).

## Acceptance check

- A new entry reaches an open stream within 2s. ("Done when" item 5, its second half.)
- The list of a copied thread holds the same gap fields as the list of the runner for the same log. A test compares them.
- A runner credential gets 403 `credential_kind` on each of these paths.
- A new read on a cold page load is listed in `platform/http/page-reads.ts`. Moved to issue 06: no page reads these routes until the hub source exists.
- `bun preflight` passes.

## Tests

1. "a copied thread shows other gap fields than the Mac"
2. "a list cursor older than the oldest tombstone misses a gone thread"
3. "a seen mark goes back"

## Files

Changed: `platform/http/routes/threads.ts` (it holds the `/api/threads` routes of today, and the `/v1` routes go beside them), `platform/http/page-reads.ts`, `platform/db/copy.ts`. New: `platform/hub/bus.ts` (the in-process bus).

## Dependencies

Issues 02 and 03. Sign-in issue 04 (the proof). Sign-in issue 07 (the map of connections).

## Follow-ups

The security review of this issue left these for later:

1. Measure the cost of the turn-start reads (`tail=` and `GET …/history`) on a long copy, and report it.
2. A limit on the open streams of one credential. Today each stream holds one page of the copy and at most `LIVE_QUEUE_MAX_BYTES` of live frames, but a credential can open any number of streams.
