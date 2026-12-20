# The phone home list

Wave 4. Spec: [the screens of a thread](../spec.md), section 5.12.

## What

1. The push stack of the phone layout: a header with a back button on each screen above the home list. No tab bar. Each screen has its own URL, so the back of the browser and the back button agree.
2. The home list: the header row "Threads" with search and more, then "Needs you", "Working" and "Recent", in this order.
3. The groups read `GET /v1/threads` and `GET /v1/threads/events`, and `ownerOf` of issue 04. "Needs you" holds the threads whose owner is `you`. "Working" holds the threads with a running turn. "Recent" holds the rest that are not archived, newest last entry first.
4. A card of "Needs you": the kind, the agent and the repository, the age, the title or the question, and the actions in place. The open card comes from the tail of the stream of the thread (protocol question 7.3), and the answer is the same command as in issue 03.
5. A row: the place, the repository, the agent, the state, the title, and the line of the owner label and the pull requests.
6. The bottom bar: "Workspace" with a live mark and the count of agents that run, and a compose button. Workspace opens the Workspace list of the shell spec. Compose opens the new thread screen of issue 10.
7. The usage line at the top of the list from 80% of a limit (question 7.1). It shows only for a source that sends `rate_limit.sample`.

## Why

The phone is where the owner answers a card away from the Mac. Round 12 settled the order and the push stack.

## Acceptance check

- At 390px wide, a thread with an open approval shows in "Needs you", above the threads that run.
- "Approve" on the card sends `approval.answer`, and the card leaves the group after `approval.update`.
- The back button and the back of the browser both go to the home list.
- `bun preflight` passes.

## Tests

1. "an approval answered from the phone list stays in Needs you" (a browser test at 390px; score it in the pull request)
2. "an archived thread shows in Recent" (a unit test of the groups)

## Dependencies

Issues 03 and 04.
