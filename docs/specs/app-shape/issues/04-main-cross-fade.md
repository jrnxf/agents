# The main area cross-fades on a swap

Wave 3. Spec: [threads and the dashboard](../spec.md), 4.3.

## What

1. On a swap by pointer, the page that goes fades out and blurs to 2px, and the page that comes fades in. Both take 135ms with `ease`.
2. Only a swap of the view cross-fades. A move inside one view (a thread to another thread, Home to Runs) stays instant, as today.
3. Try the stock path first: the `viewTransition` option of the router on the swap row, with a transition name on the main area only. The sidebar must stay out of the snapshot, so its own motion (issue 03) runs live.
4. If the view transition freezes or doubles the sidebar motion, or blocks a click during the 135ms, stop and write the finding in this file. The fallback is a fade-in with blur of the page that comes, with no snapshot of the page that goes. Ask the owner before you ship the fallback: it is not a true cross-fade.
5. With reduced motion, keep the opacity and drop the blur.
6. With the "no motion" switch of issue 03, run no transition.
7. A browser with no view transition support swaps with no fade. Name the browsers in the pull request.

## Why

The sidebar and the page change as one motion. The blur hides two pages of text on top of each other.

## Files

- `web/src/components/shell.tsx`: the swap row link and the main area.
- `web/src/index.css`: the view transition rules.

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Click the swap row and read `document.getAnimations()`. The main area reports 135ms for the old and the new page, and the sidebar transitions of issue 03 are still in the list with their own values.
2. Frame check: pause at 30ms, 70ms and 135ms and take a screenshot at each. At 70ms both pages show partly and the old one is blurred. At 135ms only the new page shows, sharp.
3. Click a thread row in the list. No animation runs.
4. Click a dashboard screen during the 135ms. The click lands.
5. Emulate reduced motion and click the swap row. No blur shows in a frame at 70ms.
6. Open a live run, swap away and back. The run page still streams, and the replay check of `docs/replay.md` reports no new finding for one tape.
7. `bun preflight` passes.

## Tests

None, for the same reason as issue 03.

## Dependencies

Issue 03, for the values and the "no motion" switch. Issue 02 if the swap row opens the new thread page.

## Time

About 40m. The fallback adds about 20m.
