# The thread panel

Status: built in PRs 463 and 505.

Changes now shows files from Git. The panel still lacks live pull request data and merge buttons.

Wave 3. Spec: [the screens of a thread](../spec.md), sections 5.7, 5.11 and 5.14.

## What

1. The right column of the thread view, with its toggle in the top bar. It keeps its open state for each thread.
2. "Pull requests (n)": the head with the count and the sum, one open card picked by the order of section 5.7, a compact row for each other open pull request, and the merged ones folded into "N merged". It reads the view model of issue 04. With an empty list, it shows "No pull request yet" with its reason.
3. The open card: the check bar, the line that sums the checks and opens the list, and the owner box with its action from `ownerOf`. "Stop the fix" sends `turn.cancel`. "Ask to fix #n" sends `message.send`. The two merges ("Merge #n" and "Merge when green") show but stay off until the tools for threads spec gives them a command.
4. Changes: the head, the count of lines, the Review entry and one row for each file. It reads a view model that no source fills yet. With no data, it shows "No changes yet." The Review entry is a button labelled "Open PR", with an external link mark. It opens the pull request of the open card on GitHub, in a new tab. It hides with no pull request (question 7.3 and the owner's note on the label, settled on 2026-12-20). A file row opens nothing until the full-screen review exists.
5. Child threads: one row each, from the summaries whose `parent` is this thread. `GET /v1/threads` has no filter by parent, so read the joined list of issue 04 of the desktop shell.
6. Details: runs on ("This Mac" or "Host", with the fallback of section 5.2), branch (no ticket: no field holds one), model (from the option `model` of the `session` frame, with no effort until its gap closes), spent (the sum of `cost.queryCostUsd` over the thread), context. Started by does not show until the gap of the agent closes. The context bar uses the input, cache read and cache creation tokens of the last `step.usage` whose input or cache tokens are above 0 and whose `step.start` has no `parentToolUseId`. It turns to the warning color at 80%. Until the drivers spec gives the window of a model, read it from one constant for each model and say so in the pull request.
7. The list paths of the fake source of issue 01: `GET /v1/threads` and `GET /v1/threads/events`. The child threads read them, and so do issues 06 and 09 and the desktop shell sidebar (its section 8 and issue 05). A `thread.update` with `archived` that the fake source takes sets `archived` on that summary and writes the summary on `GET /v1/threads/events`. Desktop shell issue 11 checks Archive and Unarchive on it.

## Why

The panel answers "can I leave the rest running" without a scroll through the conversation. Round 12 puts the pull requests, the changes and the context use here.

## Acceptance check

- The fake source lists two fixture summaries on `GET /v1/threads`, and `GET /v1/threads/events` streams one change to one of them.
- A `thread.update` with `archived: true` sent to the fake source makes `GET /v1/threads/events` write that summary with `archived` set, and `archived: false` clears it.
- A thread with five pull requests (one fixed by the agent, one ready, two merged, one with checks that run) shows one open card, two rows and "2 merged".
- A thread with two `cost` entries shows the sum of their query costs in Spent.
- The context bar shows "412k / 1M" for a last step with that use, and the warning color from 80%.
- A call with two steps shows the use of its first step.
- A thread with a pull request shows "Open PR" in the head of Changes, and its link goes to that pull request on GitHub with `target="_blank"`. A thread with no pull request shows no "Open PR".
- Each part that is a gap shows its empty state, with no "Loading..." text.
- `bun preflight` passes.

## Tests

1. "the open card is a merged pull request while another one fails" (a unit test of the pick order)
2. "the context use counts only the output tokens" (a unit test of the count)
3. "the context bar is empty after a call that ends with a tool step" (a unit test of the count: the last step of the call has 0 input tokens)
4. "Spent counts the running total of each result" (a unit test: three queries of $1 give $3, not $6)

## Dependencies

Issues 01 and 04. Issue 01 adds the command path of the fake source, which "Stop the fix" and "Ask to fix" use. Issue 04 of the desktop shell, for the joined list of summaries.
