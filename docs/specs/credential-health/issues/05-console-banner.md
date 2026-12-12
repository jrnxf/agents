# The console banner

Wave 3. Spec: [credential health](../spec.md), section 4.7.

## What

1. `GET /api/events` sends a `credentials` frame after the `snapshot`, and again on each pause, check and resume.
2. A banner in `web/src/components/shell.tsx`, above `main`, for each paused pool, with the text of spec section 4.7 and a "Check now" button. Use a Base UI primitive for the button, and the danger tone of the design system.
3. The banner shows the times in the short form of `AGENTS.md` (`14h`, `2m`).
4. While "Check now" runs, the button keeps its width and shows a spinner. No "Loading..." text.
5. `agents runs list` prints one line above the runs while a pool is paused.

## Why

The push can be missed or swiped away. The banner is where the owner looks next, and it shows the state with no reload.

## Acceptance check

- Drive the real UI on a local build with `chrome-devtools-axi`: pause a pool in the fake service, see the banner on the home page and on a run page, press "Check now", see the banner go away. One screenshot of the banner at phone width and one at desktop width, in the pull request.
- No layout shift when the banner shows or goes.
- `bun preflight` passes.

## Tests

1. "the banner stays after the pool resumes": a unit test of the view that reads the frames.

No browser test (spec section 5).

## Dependencies

03 the resume check, for the routes and the frame data.
