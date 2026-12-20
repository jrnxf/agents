# The owner label

Wave 1. Spec: [the screens of a thread](../spec.md), section 5.8.

## What

1. A pure function `ownerOf` in `chat/client/`. Its input: the state of the thread, its open card, its last `result`, the last answer of the owner to a card, and its open pull requests with their checks and who fixes each failed check. Its output: who (`you`, `agent`, `ci`, `ready` or `none`), the label, one line of text and the actions.
2. The cases of the table in section 5.8, in its order. The first case that holds wins.
3. A view model type for a pull request in `chat/client/`: number, title, state, checks (name, state, time), the fixer (`agent` or none), the try and the limit of tries. No source fills it yet (section 5.14). The function takes an empty list until the tools for threads spec lands.
4. The text of "Ask to fix #n": "Fix the failed <check> check on #n."

## Why

Round 12 picked the split of "Agent fixing" from "Needs you". One function keeps the thread panel, the phone rows and the rows of the shell in step (rule 5).

## Acceptance check

- Each row of the table in section 5.8 has one case in a table test, in its order.
- A thread with a running fix and a ready pull request gives "Agent fixing" with the action "Merge #n".
- `bun preflight` passes.

## Tests

1. "a failed check that the agent fixes shows as Needs you"
2. "a stuck pull request hides behind a running turn of another task" (the order of the cases)

## Dependencies

None.
