# The main area cross-fades on a swap

Status: built in PR 368.
PR 466 removed the cross-fade together with the swap row (desktop shell spec, section 5.15).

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

## Finding (step 4 of What)

Measured in headless Chromium 159 on a local build with the fake service.

- **The router's `viewTransition` option blocks clicks.** It runs a document view transition. For its 135ms, `document.elementFromPoint` returns `<html>` everywhere, so a click on a dashboard screen in the sidebar is lost. `pointer-events: none` on the transition pseudo-elements does not change this.
- **It also stalls the sidebar.** The router starts the transition after its load, about 2 frames after the click. Its capture frame then falls inside the panel slide: 8 of 12 swaps dropped one sidebar frame (33ms gap), against 1 of 12 with no view transition.
- **A view transition scoped to the main area has neither flaw.** `Element.startViewTransition` on the main area, started in the click, leaves the sidebar out of the transition. A click on the sidebar during the 135ms lands. No frame drops during the motion. The page fade starts 0 to 2 frames after the panels.
- **What the scoped transition still costs:**
  - The main area takes no clicks while it fades. A pointer move or a press in the main area ends the fade at once, so the click that follows lands.
  - A second swap halfway through changes the page under the running fade. The page that came, at about 50%, goes in one frame. A true reversal would hold the route change until the fade turns back (up to 135ms) and change the view state of issue 03.
  - Only Chrome and Edge 147 and later have scoped view transitions. Safari and Firefox swap with no fade.

The pull request ships the scoped transition. The owner decides between it and the fallback of step 4.
