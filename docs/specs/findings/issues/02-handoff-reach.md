# The handoff where the owner looks

Status: built in PR 327.
Item 6 (the "Waiting for you" section of Home) is gone: PR 376 made Home the curated Overview, and `useSuspenseHandoffs` has no caller. The dismiss route, the push line and `?handoff=open` stay.

Wave 1. Spec: [findings](../spec.md), section 5.9.

## What

1. A migration adds `runs.handoff_dismissed_at` (timestamptz, optional).
2. `POST /api/runs/:id/handoff/dismiss` sets it. It answers 404 for an unknown run and 409 for a run with no offer.
3. The run API gives the state of the offer: `open`, `taken` (with the run number of the run that names it in `handoff_from`), `dismissed` or `old` (older than 7d).
4. The notifier: when a passed run sends its push and offers a handoff, the body gets the second line "`<label>`: tap to hand it to `<agent>`." The URL is `/runs/<id>?handoff=open`.
5. The run page opens the handoff dialog on load when the URL has `?handoff=open` and the offer is open. It then removes the parameter from the URL, so a reload does not open it again.
6. Home gets a "Waiting for you" section at the top of its main pane: the live runs in the `waiting` state and the open offers of the last 7 days, 5 rows at most, with a link to the rest in the run feed. Each offer row has the handoff button and "Dismiss". The section is absent with no row. It uses a skeleton in its final shape, and it does not shift the layout when it appears.
7. A taken offer shows "Handed off as run #N" in the feed and on the run page, in place of its button.
8. `docs/agents.md`: the `handoff` row says where the owner sees an offer.

## Why

`ci-triage` offered "Fix it" 22 times, and the owner took it 0 times. The owner did not know that handoffs exist: the button shows only on the run row and on the run page (spec facts 4 to 8).

## Acceptance check

- The two bug tests below pass.
- On a local build with the fake service, a passed run with an offer shows under "Waiting for you". "Dismiss" hides it. A run started from it hides it and shows "Handed off as run #N" on the source run. Take one screenshot of Home in light mode and one in dark mode.
- `bun preflight` passes.

## Tests

1. "the owner never sees a handoff in the push"
2. "a taken handoff still asks for the owner on Home"

The Home logic goes in `web/src/api/home-view.ts` with a unit test. No browser test.

## Dependencies

None. It touches `platform/notify/notifier.ts`, as the repeat push rule does. Expect a small conflict.

## Changes to the plan

- Home reads its offers from a new route, `GET /api/handoffs`: the open offers of the last 7d, 50 at most. The recent runs of Home hold only 20 runs per agent, so they can miss an offer that is days old.
- A waiting row shows the title of the run, not the question. The live run list holds no question text.
- The age of an offer counts from the end of its run.
- When the target agent can no longer take the offer, the run shows no handoff, so it shows no "Handed off as run #N" line either.
