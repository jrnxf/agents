# The Workspace

Wave 4. Spec: [the desktop shell](../spec.md), sections 5.12, 5.13 and 5.15. Open question: 7.4.

## What

1. The foot row "Workspace" opens the last Workspace screen, or Agents the first time.
2. The quota sits at the right of the Workspace row, in the same row: a bar and "41% of week", with the hover text "Weekly quota: 41% used. It resets Thu 09:00." It reads `GET /api/usage` of the host, window `seven_day`, each 30s. With no hub, it does not show.
3. The section sidebar: "‹ Threads" with the open count, the group "Workspace" with the five screens and their meta, and the foot line of the hub ("Hub online v0.2.0" or "No hub").
4. The five screens at the level of round 12 of the mocks, with the data of the table of section 5.13, at the routes `/agents`, `/machines`, `/usage`, `/repositories` and `/settings`. Agents and Usage reuse the queries of today. Machines shows This Mac from `/v1/info` and Host from `/api/machine`. Repositories shows the open count from the summaries and the image from the host API.
5. With no hub, Agents and Usage show "Pair a hub to see this." The other screens show what the runner gives.
6. The "Open" action of a repository row opens the full list and scrolls to that group with a short flash.
7. Each route of the table of section 5.15 does what that table says. The agent page, the repository page, `/runs`, `/runs/$runId`, `/known-issues`, `/tickets` and `/schedule` keep working.

## Why

Round 12 of the mocks moves the dashboard screens to one foot row, so the sidebar stays about threads. Question 7.4 can switch the section sidebar to a full-width screen. The screens stay the same either way.

## Acceptance check

- A click on "Workspace" opens the section sidebar and the Agents screen. "‹ Threads" goes back to the list.
- The quota shows in the Workspace row, at its right, not in a row of its own.
- A screenshot of each of the five screens at 1512 × 945 in light and in dark, with the fake service, matches round 12 of the mocks.
- With no hub configured, the quota does not show and Agents says "Pair a hub to see this."
- Each route of the table of section 5.15 opens what the table says.
- `bun preflight` passes.

## Tests

1. "an old link to a dashboard screen breaks"
2. "the quota bar shows 0% with no hub"

## Dependencies

Issue 05.
