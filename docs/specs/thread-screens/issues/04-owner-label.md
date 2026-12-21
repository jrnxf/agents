# The owner label

Status: built in PR 456.

PR 500 added the failed state to runner summaries. Without a stream, the label still lacks the last card answer and the reason a turn stopped.

Wave 1. Spec: [the screens of a thread](../spec.md), sections 5.4 and 5.8.

## What

1. The open card view model in `chat/client/`: from the entries of a thread, the card that waits for the owner now, or none. An `approval` with no `approval.update` of its id is open. A question card joins it when the drivers spec adds the event. Issues 03 and 09 and `ownerOf` read it.
2. A pure function `ownerOf` in `chat/client/`. Its input: the state of the session (`idle`, `running`, `waiting`, `ended` or `failed`), whether the thread has entries past the seen mark, its open card, its last `result` and whether the turn of that `result` has a `run.cancel`, the last `rate_limit.sample` with the status `rejected` before that `result` in its turn, the last answer of the owner to a card in the turn of the last `result`, if one came, and its open pull requests with their checks and who fixes each failed check. Each input but the state is optional. Its output: who (`you`, `agent`, `ci`, `ready` or `none`), the label, one line of text and the actions.
3. The cases of the table in section 5.8, in its order. The first case that holds wins. The runner sets `failed` for a failed turn by the same rule (`turnFailed` in `chat/protocol`). For a source that sets no `failed`, the function derives a failed turn from the last `result`: the session state `failed`, or, when no turn runs, a `result` with the status `error` that is not a cut turn with the subtype `runner_restart_resume`, `_cancel`, `_approval`, `_limit` or `_setting`. A turn with a `run.cancel` of its `turn` id did not fail: the owner stopped it, or "Send now" cut it. It continues to the next cases, so with no pull request it gives "Done". A turn whose last card answer was a deny did not fail either: its `result` with the status `error` gives "Stopped". The "Stopped" case holds only when the `result` after the deny has the status `error`. A failed turn that the owner saw gives "Failed" only when no pull request has a failed check that no agent fixes. A cut turn with `_approval`, `_limit` or `_setting` and no running turn gives `you`, "Needs you", and the line of section 5.9. It never counts as failed, also in the state `failed`, so it never gives "The run failed" or Retry. A turn that a limit stopped does not count as failed either: it gives `you`, "Needs you", the window and the reset time, and Open, with no Retry.
4. The fallback of section 5.8 for a row with no stream: with only the state, the last `seq` and the seen mark, the function gives "Needs you", "Failed", "Agent working" or "Done", and never throws. When the summary carries the last `result` with the `run.cancel` of its turn (a gap, section 5.14), the row passes them on, and a cut turn that waits gives "Needs you" and the line of section 5.9.
5. A view model type for a pull request in `chat/client/`: number, title, state, checks (name, state, time), the fixer (`agent` or none), the try and the limit of tries. No source fills it yet (section 5.14). The function takes an empty list until the tools for threads spec lands.
6. The actions of a failure (section 5.8). "Ask to fix #n", for a failed check on a pull request, sends `message.send` with "Fix the failed <check> check on #n.", from the round 12 mock. The text of that case has two forms: "The agent gave up on #n after N tries" when an agent tried a fix, and "<check> failed on #n" when no agent tried one, as the mock writes it. A failed turn with no failed check gives "Retry", which sends `turn.retry`, in the table and in the fallback of a row with no stream. It does not send the text "Fix the failed tests." of the mock: a failed turn here is any `result` with the status `error`, not only failed tests.
7. The "needs you" rule of section 5.8: a thread counts as "needs you" when `ownerOf` gives `you` and the thread is not snoozed. The desktop shell spec says what a snooze is (its section 5.17), and its issue 04 holds the set and applies the snooze. `ownerOf` does not read the snooze. Until the protocol says when its "needs you" mark is set, the function derives it from the state `waiting`, or the state `failed` with entries past the seen mark. With a stream, a cut turn that waits, a turn that a limit stopped and a failed last `result` with entries past the seen mark give `you` too. A row with no stream gives them only when the summary carries the last `result` with the `run.cancel` of its turn (a gap, section 5.14). It does not read the mark of the summary. Issue 09 and the desktop shell count "needs you" with this function and the snooze of the shared core only.

This issue has no screen of its own. The coordinator chose a slice of pure functions: the open card view model and `ownerOf` are the one seam that issue 03, issue 05, issue 09 and issue 04 of the desktop shell read. The shell spec links to the table of section 5.8 and imports this function.

## Why

Round 12 picked the split of "Agent fixing" from "Needs you". One function keeps the thread panel, the phone rows and the rows of the shell in step (rule 5). It is in wave 1 so that issue 04 of the desktop shell, in the second wave of that spec, can import it.

## Acceptance check

- Each row of the table in section 5.8 has one case in a table test, in its order.
- Each row of the fallback table has one case in the same test.
- A thread with a running fix and a ready pull request gives "Agent fixing" with the action "Merge #n".
- A deny, then a `result` with the status `error`, gives "Stopped" and `none`, not "Failed".
- A deny with no `result` after it does not give "Stopped". A deny with a `result` of the status `success` after it does not give "Stopped" either.
- A turn that the owner stopped (a `run.cancel`, then a `result` with the status `error` and the subtype `driver_stopped`) gives "Done", not "Failed".
- A failed turn that the owner saw, with a failed check that no agent fixes, gives "Needs you" and "Ask to fix #n".
- A failed thread with entries past the seen mark gives `you`. The same thread with its seen mark at its last `seq` gives "Failed" and `none`.
- A thread in the state `waiting` with no open card gives `you`.
- A failed turn with no failed check gives the action "Retry", which sends `turn.retry`. Only a failed check on a pull request gives "Ask to fix #n".
- A thread in the state `idle` whose last `result` is a cut turn with `runner_restart_approval` gives `you` and "Needs you".
- A thread in the state `failed` whose last `result` is a cut turn with `runner_restart_limit` gives "Needs you" and the line of section 5.9, not "The run failed" or Retry.
- A row with no stream whose summary carries a last `result` of a cut turn that waits gives "Needs you", with no Retry.
- A deny in an earlier turn, then a failed `result` in a later turn with no card, gives the failed rows, not "Stopped".
- A failed check that no agent tried to fix gives "test failed on #n", not "after N tries".
- `chat/client/` has no import from `web/`.
- `bun preflight` passes.

## Tests

1. "a failed check that the agent fixes shows as Needs you"
2. "a stuck pull request hides behind a running turn of another task" (the order of the cases)
3. "a cancelled approval keeps its buttons" (a unit test of the open card view model)
4. "a failed run that the owner saw still counts as needs you" (the rule of the count)
5. "a failed runner turn in the state idle shows Done" (a `result` with the status `error` and the state `idle` gives "Failed", or "Needs you" with entries past the seen mark)
6. "a turn the owner stopped shows as failed" (a `run.cancel`, then a `result` with the status `error` and the subtype `driver_stopped`, gives "Done")

## Dependencies

None. Issue 04 of the desktop shell depends on this issue.
