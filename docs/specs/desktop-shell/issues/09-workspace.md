# The Workspace

Status: built in PR 487.

Agents, Machines and Usage still need data from a paired hub. Usage has no quota for the Mac account.

Wave 6. Spec: [the desktop shell](../spec.md), sections 5.4, 5.12, 5.13 and 5.15. The owner picked the section sidebar on 2026-12-20 (spec section 7).

## What

1. The foot row "Workspace" opens the last Workspace screen, or Agents the first time.
2. The quota sits at the right of the Workspace row, in the same row: a bar and "41% of week", with the hover text "Weekly quota: 41% used. It resets Thu 09:00." It reads `GET /api/usage` of the host, window `seven_day`, each 30s. With no hub, it does not show.
3. The section sidebar: "‹ Threads" with the open count, the group "Workspace" with the five screens and their meta, and the foot line of the hub ("Hub online v0.2.0" or "No hub").
4. The five screens at the level of the owner's mocks, with the data of the table of section 5.13, at the routes `/agents`, `/machines`, `/usage`, `/repositories` and `/settings`. Agents and Usage reuse the queries of today. Machines shows This Mac from `/v1/info` and Host from `/api/machine`. The toggle "Pause new runs" ("Take new runs") and "Pair a machine" are hidden: no source carries them yet (spec section 5.24). Repositories lists the repositories in the places of the summaries, plus the host list with a hub. It shows the open count from the summaries and the image from the host API. "Add a repository" is hidden (spec section 5.24).
5. In the shell, until the sign-in spec lands, each screen that reads the host API shows "Pair a hub to see this.": Agents, Usage, the Host card, the image column, and the routes `/runs`, `/known-issues`, `/tickets` and `/schedule`. The quota bar does not show (spec section 5.12). The other screens show what the runner gives.
6. The browser build reads the host API as today, and hides the This Mac card (spec section 5.4).
7. The "Open" action of a repository row opens the full list of issue 06 and scrolls to that group with a short flash.
8. Each route of the table of section 5.15 does what that table says. The agent page, the repository page, `/runs`, `/runs/$runId`, `/known-issues`, `/tickets` and `/schedule` keep working in the browser build.

## Why

The owner's mocks move the dashboard screens to one foot row, so the sidebar stays about threads. The shell sends nothing to the hub before the sign-in spec (spec section 5.4), so a host screen in the shell has no data until then. The browser build must keep its screens.

## Acceptance check

- A click on "Workspace" opens the section sidebar and the Agents screen. "‹ Threads" goes back to the list.
- The quota shows in the Workspace row, at its right, not in a row of its own.
- A screenshot of each of the five screens at 1512 × 945 in light and in dark, with the fake service, matches the owner's mocks.
- In the shell with no hub, the quota does not show, and Agents and `/runs` say "Pair a hub to see this."
- In the browser build, Agents and `/runs` show the data of the fake service.
- With no hub, the Repositories table has one row for each folder of the summaries, labelled by the repository, else the last part of the folder path. No "Add a repository" button shows.
- Machines shows no "Pause new runs" and no "Pair a machine" control.
- "Open" on a repository row opens the full list on that group.
- Each route of the table of section 5.15 opens what the table says.
- `bun preflight` passes.

## Tests

1. "an old link to a dashboard screen breaks"
2. "the quota bar shows 0% with no hub"
3. "a host screen in the shell sends a request to the host"

## Dependencies

Issues 05 and 06.
