# The palette and the search

Wave 3. Spec: [the desktop shell](../spec.md), section 5.11.

## What

1. ⌘K and the search row open the palette (Base UI). It replaces the command menu of today.
2. Three groups: "Go to" (Full list of threads, Needs you, New thread, Agents, Machines, Usage, Repositories, Settings), then threads, then agents. At most 12 items.
3. The search runs in the shared core over the summaries: title, repository, branch, agent. No request.
4. ↑ and ↓ move, Enter opens, Esc closes.
5. The items of "Go to" and their keys read the key table of issue 11. Until that lands, they read a table in this issue that issue 11 then takes over.

## Why

Codex opens its command menu on ⌘K, and Slack starts a search on ⌘K (spec section 2). The palette is also the way to the screens that left the sidebar: Runs, Known issues, Tickets and Schedule.

## Acceptance check

- ⌘K opens the palette with focus in its field. Typing a word of a title shows that thread first in the threads group.
- Enter on "Settings" opens Settings. Enter on a thread opens it.
- With 200 fixture summaries, a key press updates the list within one frame (16ms), measured through `chrome-devtools-axi`.
- `bun preflight` passes.

## Tests

1. "the palette shows more than 12 items"
2. "a search sends a request for each key"

## Dependencies

Issue 04.
