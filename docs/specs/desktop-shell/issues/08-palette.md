# The palette and the search

Status: built in PR 477.

Search covers thread details. It cannot search the text of the log yet.

Wave 5. Spec: [the desktop shell](../spec.md), sections 5.11 and 5.15.

## What

1. ⌘K and the search row of issue 05 open the palette (Base UI). It replaces the command menu of today.
2. Three groups: "Go to", then threads, then agents. "Go to", in this order: Full list of threads, Needs you, Agents, New thread, Machines, Usage, Repositories, Settings, Runs, Known issues, Schedule, Tickets, Archived threads.
3. The palette shows 12 rows at most, and its list scrolls past that.
   The threads group draws the best 20 matches, and a last row names the rest: "12 more threads. Type to narrow." With 200 fixture summaries and no cap, a key press took 24ms, over the one-frame budget of the acceptance check.
4. The search runs in the shared core over the summaries: title, repository, branch, provider, model. No request.
5. ↑ and ↓ move, Enter opens, Esc closes.
6. The items of "Go to" and their keys read the key table of issue 11. Until that lands, they read a table in this issue that issue 11 then takes over.
7. "Archived threads" opens the Archived view of issue 11. Until that lands, the entry is hidden.

## Why

Codex opens its command menu on ⌘K, and Slack starts a search on ⌘K (spec section 2). The palette is also the only way to the screens that left the sidebar: Runs, Known issues, Schedule and Tickets. The order of the first four items follows the owner's mocks.

## Acceptance check

- ⌘K opens the palette with focus in its field. Typing a word of a title shows that thread first in the threads group.
- A click on the search row opens the palette.
- An ended thread shows, with "Ended 2d" as its hint (spec 5.9 state table). An archived thread does not: the Archived view lists it.
- Each "Go to" item opens its route, a thread item opens `/threads/$threadId`, and an agent item opens `/agents/$agentId`. A test walks each item and reads the URL.
- Enter on "Settings" opens Settings. Enter on a thread opens it.
- With 200 fixture summaries in the fake source of the thread screens, a key press updates the list within one frame (16ms), measured through `chrome-devtools-axi`.
- `bun preflight` passes.

## Tests

1. "the palette list grows taller than 12 rows"
2. "a search sends a request for each key"
3. "a screen that left the sidebar has no way in"

## Dependencies

Issues 04 and 05. The thread screens issue 05, for the list paths of the fake source.
