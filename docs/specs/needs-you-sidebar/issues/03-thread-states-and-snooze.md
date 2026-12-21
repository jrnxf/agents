# The thread states and the snooze

Status: built in PR 398.
The host part stays: the `threads` table, `sectionOf`, the sidebar read, snooze and settle. The Working, Snoozed and Settled groups of the web left with the thin sidebar (PR 466).

Wave 2. Migration. Spec: [the Needs you sidebar](../spec.md), 4.2, 4.4, decisions 1, 5, 8 and 9, and risk 1.

## What

1. A `threads` table, in one migration at the next free number. Key `chain`, with a cascade from `runs`. One column now: `snoozed_until`. A row exists only after the first write. `thread_views` stays as it is.
2. `sectionOf()` in `platform/db/threads.ts`: the rule of spec 4.2 as one Drizzle expression. Drizzle has no `CASE` builder, so the expression is one `sql` fragment, and only here.
3. Every read and every count imports `sectionOf()`. No query writes the rule again. Group by column position (`groupBy(sql\`1\`)`), as `groupThreads` does.
4. The sidebar read, `GET /api/threads/sidebar`: the Needs you rows, the Working rows, the Snoozed rows, the first 5 Settled rows and each total. Name it in `platform/http/page-reads.ts` in the same commit. It replaces the two thread reads and the handoff read of the shell.
5. The settled paging: `GET /api/threads?section=settled`.
6. The writes:
   - `POST` and `DELETE /api/threads/:chain/snooze`.
   - `POST /api/threads/:chain/settle`: Dismiss. It writes `thread_views.seen_at` for a failure and `runs.handoff_dismissed_at` for an offer. No settled flag (decision 1).
7. A new run, a follow-up or a retry of a thread clears its snooze (decision 5).
8. A thread frame with the chain on `/api/events`, after each write. Each open tab reads the sidebar again.
9. The Working, Snoozed and Settled groups, each one collapsible. Working rows show a spinner and "Working 1h" or "Queued 3m". Snoozed rows show the time left. Settled shows the first 5, then "Show N more".
10. Skeleton rows in the final shape of each group while it loads. No "Loading..." text, no layout shift.
11. The count on the Dashboard swap row reads the same data, and leaves out snoozed threads (decision 9).
12. A plain Snooze item in a ⋯ menu, until issue 04 gives it its final home.

## What the build changed

- The migration is `0075_threads.sql`.
- `sidebarThreads()` in `platform/db/threads.ts` is the sidebar read. It takes up to 200 open threads (Needs you, Working and Snoozed) and the first 5 Settled threads, in two lists and one count. The route and the tests call it.
- The three reads of `sidebarThreads()` share one read-only snapshot. On separate connections, a run that ended between them showed under Needs you in the rows and under Working in the totals.
- A retry starts its own chain, so `createRunIn` ends the snooze of the thread it retries, as well as the snooze of the chain of a follow-up.
- The shell held no handoff read, so the sidebar read replaces only the two thread reads.
- Settle answers 409 for a thread that waits on an answer. For a failure it marks the thread seen, and it dismisses every open offer of the thread, so the thread reaches Settled.
- The longest snooze is 31d. The ⋯ menu offers "For 1h", "Until tomorrow" (9:00) and "Until Monday" (9:00). A snoozed row has a "Wake now" item.
- The Runs screen keeps its own status and its needs-you view. They ignore the snooze, because spec 11 puts that screen out of scope.
- The Overview has no needs-you read today, so nothing there imports `sectionOf()`.
- Thread changes publish in the service process, not with a Postgres NOTIFY, because only the service writes them.

## Why

The owner sees every thread in one place it belongs, and can put a thread away until later. One rule means the list, the counts and the pages never disagree.

## Files

- `platform/db/migrations/`: the `threads` table.
- `platform/db/schema.ts`, `platform/db/threads.ts`: the table, `sectionOf()` and the reads.
- `platform/http/routes/threads.ts`: the routes.
- `platform/http/page-reads.ts`: the sidebar read.
- `web/src/api/queries.ts`, `web/src/components/sidebar-panels.tsx`, `web/src/components/shell.tsx`: the groups and the count.

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Start a run. It shows under Working. Let it end with a question. It moves to Needs you.
2. Snooze it. It moves to Snoozed with the time left, and the Dashboard count drops by one.
3. Answer from the thread page with the snooze still set. The new run ends the snooze, and the row shows under Working.
4. Dismiss an offer and a failure. Each moves to Settled. Open another failed thread. It moves to Settled too.
5. Open two tabs. A snooze in one shows in the other with no reload.
6. Throttle the network and reload. Each group shows skeleton rows and does not shift.
7. Replay one tape (`docs/replay.md`) and look at the sidebar frames, since the Working rows change during a live run.
8. Light and dark, desktop width and the narrow sheet.
9. `bun preflight` passes, with the page-reads browser test.

## Tests

1. Database: "a snoozed thread still shows under Needs you".
2. Database: "a thread shows in two sections, or in none, or the sidebar and the count disagree". It makes one thread in each state, with and without a snooze, and reads it through every read that imports `sectionOf()`.

## Dependencies

Issue 01. Decisions 1 and 5 are made.

## Time

About 2h.
