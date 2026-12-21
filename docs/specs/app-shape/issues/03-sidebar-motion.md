# The panels slide and the swap label cross-fades

Status: built in PR 367.
The desktop shell spec (section 5.15) replaced the two panels, so PR 466 removed this motion.

Wave 2. Spec: [threads and the dashboard](../spec.md), 4.3.

## What

1. Both panels stay mounted. The panel that is off rests 16px away (threads to the left, dashboard to the right) at opacity 0.
2. Transition the transform in 180ms with `cubic-bezier(0.23, 1, 0.32, 1)`.
3. Transition the opacity with the same curve: 180ms for the panel that comes, 80ms for the panel that goes.
4. The two labels of the swap row cross-fade in 135ms with `ease`.
5. The dashboard panel has the sidebar background, so no text shows through it.
6. With reduced motion, keep the opacity and drop the transform.
7. Put the values in one place (CSS custom properties or one small module), so issue 04 and issue 05 read them.
8. Add a "no motion" switch that a caller can set for one swap. Issue 05 uses it. A first paint and a reload also use it: no panel moves on load.
9. Use CSS transitions, so a second click turns the motion back from where it is.

## Why

The owner picked "Slide 16px, quick fade-out". The fast fade of the panel that goes keeps the two lists from showing through each other.

## Files

- `web/src/components/shell.tsx` (or the panel files of issue 01).
- `web/src/index.css`: the custom properties and the reduced motion rule, if CSS holds the values.

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Click the swap row, and in the same task read `document.getAnimations()`. The transform transitions report 180ms and the curve above. The opacity of the panel that goes reports 80ms. The label reports 135ms.
2. Frame check: pause each animation, set `currentTime` to 40ms, 90ms and 180ms, and take a screenshot at each. At 90ms the panel that goes is not visible. At 180ms the panel that comes is at rest, at the same x as before the swap.
3. Click the swap row two times within 100ms. The panel turns back with no jump, and the row that ends up in use takes clicks at once.
4. Emulate reduced motion and click. No transform transition runs, and the opacity still fades.
5. Reload on a thread and on `/runs`. No animation runs on load.
6. Record the swap at 60 frames a second in the menu sheet at 600px wide. No frame shows a panel outside the sheet.
7. `bun preflight` passes.

## Tests

None. A duration, a curve and a position are styles, and `docs/testing.md` excludes them.

## Dependencies

Issue 01.

## Time

About 30m.
