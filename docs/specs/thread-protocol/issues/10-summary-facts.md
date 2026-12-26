# The summary facts

Status: built in PR 598.

Wave 6. Spec: [thread protocol](../spec.md), section 5.17, and the owner's picks of 2026-12-21, second round (protocol question 7.7). The form of `latestEvent` is a reversible pick of the second round (spec section 6).

## What

1. The protocol additions, in `chat/protocol/thread.ts`. Five optional fields join `threadSummarySchema`:
   - `stateSince`: ms.
   - `latestEvent`: `{ kind, ... }` or null. The kinds are `message`, `text`, `tool`, `approval`, `question` and `result`, each with the values of the table in spec section 5.17. Each text value is one line of at most 160 UTF-16 code units. A kind that a reader does not know reads as absent.
   - `lastResult`: `{ turn, status, subtype, at, cancelled?, cause? }` or null.
   - `lastCardAnswer`: `{ answer, toolName }` or null. An unfamiliar `answer` reads as absent.
   - `limit`: `{ window, resetsAt }` or null.

   `seenSeq` is issue 09. It is state of the reader, so this issue does not make it.
2. The types of the facts move to `chat/protocol`. Today `chat/client/owner-label.ts` defines `LastResult`, `LimitStop` and `CardAnswer` (lines 41 to 56), and `OwnerInput` reads them (lines 69 to 71). They become the types of the schema fields above. `LastResult` gains `turn`, `at` and `cause`. `owner-label.ts` and `chat/client/threads/gaps.ts` import them from `chat/protocol`.
3. `summaryFacts(facts, entry)`, a pure function in a new file `chat/protocol/summary-facts.ts`. It folds one entry into the four facts of the log: `latestEvent`, `lastResult`, `lastCardAnswer` and `limit`. It moves the rules from the reducers of `chat/client` that the screens use now: the last `result` and the `run.cancel` of its turn, the last card answer of that turn, and the last rejected limit sample of that turn. The screens import it from `chat/protocol` in their place.
4. `toolArgument` moves from `chat/client/steps.ts` to `chat/protocol`, so `latestEvent` and the step lines pick the same argument. `chat/client/steps.ts` imports it.
5. `oneLine(text, max)`: a pure function in `chat/protocol` that takes the first line and cuts it to `max` code units between two characters, with `…`. `summaryFacts` uses it for each text value.
6. `stateSince`, which is not folded from entries:
   - The runner sets it on its own clock when the state name changes. It keeps it in the `state_since` column of the `threads` row (`runner/store/schema.ts`), so a restart that keeps the state name keeps the time.
   - The `state` frame of the line gets an optional `since` with the same value (`chat/protocol/line.ts`). The hub copies it, so the hub never uses the time that the frame came.
7. The runner:
   - The store keeps the four facts of each thread on the `threads` row, as one JSON column `facts`. The next schema version of `runner/store/migrate.ts` adds `facts` and `state_since`. It fills the facts of each thread from its log, once.
   - The thread host (`runner/thread/host.ts`) runs `summaryFacts` on each entry, in the same transaction as the entry.
   - `summaryOf` in `runner/core/core.ts` puts the five fields on the summary.
   - A summary goes out again only when a field changes (`runner/core/list.ts`).
8. The app:
   - `latestEvent` in `chat/client/threads/gaps.ts` becomes the kind and its values.
   - `latestLineOf(latest)`, in a new file `chat/client/latest-line.ts`, words a kind with the words of the step lines of the thread view. `latestEventOf` in `chat/client/threads/band.ts` calls it, and falls back to the title.
   - The fixture summaries of the fake source (`web/src/api/fake-source/fixtures/`) and `chat/client/threads/summaries.fixtures.ts` hold the kinds.
9. Fixtures in `tests/fixtures/protocol/`: a summary with each field, one with each kind of `latestEvent`, one with a kind that version 1 does not know, and one with a text value of 161 code units (invalid).

## Why

The owner picked six flat fields that the source works out (spec section 6, protocol question 7.7). Today a row with no stream shows the title and the time of the last entry. It cannot show a cut turn that waits, a stop or a limit. The client types the fields already, and the hub copy spec plans to fill them. T3 Code and Codex put such worked-out fields on their list object.

The review of the pick added two rules. `seenSeq` is state of the reader, so it stays with issue 09, and `summaryFacts` does not make it. `latestEvent` has a form and a cap: each app words the line, so a change of words needs no new runner and a row matches its thread view. `stateSince` is state of the runner too: it comes from the state change, not from an entry.

## Acceptance check

- For a recorded thread, `summaryFacts` over each entry gives the same four facts as the reducers of the screens give from the stream.
- A row with no stream shows "A cut turn waits", "Stopped" and "A limit stopped the turn" from the summary alone (spec section 5.24, item 5).
- For a thread whose last entry is a `tool.input` of `Bash`, `latestEvent.arg` equals `toolArgument` of that input.
- A summary with a kind of `latestEvent` that the app does not know shows the title.
- A restart of the runner that keeps the state name keeps `stateSince`. The hub copy shows the `since` of the `state` frame.
- After the migration, each old thread has its facts.
- `bun preflight` passes.

## Tests

1. "the latest event of a tool call names another argument than its step line" (checks the `tool` and `arg` fields)
2. "a long first line makes the summary larger than its batch"
3. "an unknown kind of latest event blanks the row"
4. "a restart of the runner resets the age of a state"
5. "a thread from before the migration has no facts"

## Files

New: `chat/protocol/summary-facts.ts`, `chat/client/latest-line.ts`. Changed: `chat/protocol/thread.ts`, `chat/protocol/line.ts`, `chat/protocol/index.ts`, `chat/client/steps.ts`, `chat/client/owner-label.ts`, `chat/client/threads/gaps.ts`, `chat/client/threads/band.ts`, `chat/client/threads/summaries.fixtures.ts`, `runner/store/schema.ts`, `runner/store/migrate.ts`, `runner/store/store.ts`, `runner/thread/host.ts`, `runner/core/core.ts`, `runner/core/list.ts`, `web/src/api/fake-source/fixtures/`, and the fixtures in `tests/fixtures/protocol/`.

## Dependencies

Inside this spec:

- Issue 09, for `seenSeq` on the summary and its rule.
- Issue 13 adds `cause` to `run.cancel`. If it has landed, `lastResult.cause` copies it. If not, issue 13 adds that copy.
- Issue 11 reads the fields of this issue: `lastResult` (its `status`, its `subtype` and `cancelled`), `limit` and `lastCardAnswer` (its `answer`).

Across specs:

- The hub copy spec, section 5.6: the hub fills the four facts with `summaryFacts` of `chat/protocol`, `stateSince` from the `since` of the `state` frame, and `seenSeq` from `thread_seen`. The plan was that its push words `latestEvent` with `latestLineOf`. That is a change to hub copy issue 02. PR 673 made the fold: the hub folds the four facts at each batch that changes the copy (`foldGaps` in `platform/db/copy-reads.ts`). The push does not use `latestLineOf`. It sends fixed texts, or the tool name of an approval (`PUSH_TEXT` and `approvalText` in `platform/notify/thread-push.ts`).
- The desktop shell spec (its section 5.24) and the thread screens spec (its section 5.14) close their gaps of these fields when this issue lands.

## What it does not do

- The worktree fields of the summary: the runner spec second round (its section 5.15).
- A new kind of `latestEvent`. A later round can add one (rule 7).
- The "needs you" mark: issue 11.

## Notes from the build

- No `facts` column, and no fill step. The thread host reads the whole log at its load in any case, so it folds the four facts in memory with `summaryFacts`, at the load and at each commit. A store step is SQL only, so it could not run the fold. "After the migration, each old thread has its facts" holds through that fold (test 5).
- The runner store step adds `state_name` beside `state_since`, so the host knows whether a restart kept the state name. The host sets both when the name changes, outside the lane, as the seen mark does.
- `arg` is `stepArgument`, not `toolArgument`: the step line of Bash names its `command`, of Read its `file_path`, of Agent its subagent and task. For a Bash call as `claude` writes it, the two give the same value. Spec section 5.17 says so now.
- The schema keeps a kind of `latestEvent` and an `answer` that it does not know, as they came (rule 7: the fixture test parses each valid line back to itself). `latestLineOf` and `ownerOf` read them as absent.
- Tests 4 and 5 keep their names. Test 4 checks that a restart that keeps the state name keeps `stateSince`, and that a new name starts a new time. Test 5 checks that a thread of a store from before the step gets each fact.
- The hub stores the `since` of a `state` frame in `thread_copies.state_since` (migration 0085), so hub copy issue 02 needs no new column.
- The runner sends `since` in each `state` frame, from `stateSince` of the summary (`sendState` in `runner/hub/line.ts`, PR 664). The hub reads `thread_copies.state_since` into the `stateSince` of the copy summary (`copySummary` in `platform/http/routes/threads.ts`, PR 673). For a host stop, the thread push takes `stateSince` from the summary of the `index` frame in `thread_copies.summary` (`threadPushOf` in `platform/notify/thread-push.ts`, PR 808).
- Until the restart rule ran, the host gives the stored `stateSince`. Before it, the queue has no turn, so a turn that the restart cut read idle, and a running row read "Running 0s" after each restart (fix round 1 of the review).
- A host that stopped shows `failed` with the time that it stopped, not the time of the state before. A host that a failed restart check stopped stores the failed mark before the halt, also when a commit of the check failed, and then writes one `restart.failed` entry, which a store fault can lose. Other closes store none.
- The reply counts only when its turn is the turn of the `result` (fix round 2): a turn cut with no `result` leaves its text, and the next turn must not show it. The latest line drops inline markdown marks, because 5 of 23 done turns in a sample had code spans, bold or links in the first line.
- A follow-up PR moved the plain text to the source, before the cut, so a cut link is not left raw. It keeps a code span as it came, keeps a mark with no pair, and keeps a dunder name. A message, a reply or a question that opens with a code block shows the first line of words after it. A text step of code alone gives no latest event. `plainLine` reads at most 2048 characters, because its patterns take time in the square of the length.
- The hub refuses a `since` that is not a safe whole number with `copy_entry_time_invalid`, and the line stays open (fix round 2). The schema of the frame stays `z.number()`, as the `at` of an entry: a frame that fails the schema closes the line for each thread of the runner.
- A `result` with the status `success` gives the last text step of its turn as `latestEvent` (fix round 1 of the review). Before, a done row read "Done 1h · Done" and lost the last reply of the agent. The thread lists of ChatGPT, Claude and Codex show the last reply. A failed or a cut turn keeps the `result` kind. Spec section 5.17 says so now.

## Rollback

Stop the runner first: the store uses WAL. Then run `sqlite3 <runner data dir>/store.db "ALTER TABLE threads DROP COLUMN state_name; ALTER TABLE threads DROP COLUMN state_since; PRAGMA user_version = 7;"`. The version moves when a later step merges first. On the hub, the down part of migration 0085 drops `thread_copies.state_since`.
