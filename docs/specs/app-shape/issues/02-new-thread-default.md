# The app opens on a new thread

Status: built in PR 373.
The new thread page is at `/`. Home moved to `/overview`, not `/dashboard`, and the desktop shell spec (section 5.15) moves it to `/agents`.

Wave 2. Spec: [threads and the dashboard](../spec.md), 4.2 and questions 6.1 and 6.2.

## What

1. Add the new thread page at `/`, with the header "New thread". Its body is the answer to question 6.1. With the recommendation, it shows the fields of the start dialog on the page, from one shared form component, with no new design.
2. Move Home to `/dashboard`. Keep its loader, its skeleton and its error state.
3. Update the list of screens, the "Go to" group of the command menu, and each link to Home in the web app.
4. The "New thread" row and the `N` key go to the new thread page. The row is active on that page.
5. A start from the page opens the thread page, as the dialog does today.
6. Search the platform for a mail, a push or a CLI line that links to `/` as Home. Change each one to the new Home URL.
7. Do not build a composer, a repository picker or a send animation here.

## Why

The owner decided that the app opens on a new thread. Home becomes one page of the dashboard.

## Files

- `web/src/router.tsx`: the two routes.
- `web/src/routes/`: a new file for the new thread page.
- `web/src/components/start-dialog.tsx`: the shared form, if question 6.1 gets answer (a).
- `web/src/components/nav.ts`, `web/src/components/command-menu.tsx`, `web/src/components/shell.tsx`.
- `web/src/app/skeletons.tsx`: a skeleton of the new page if it loads data.
- `e2e/manual-start.spec.ts`, `e2e/run-view.spec.ts`: both open `/` and expect the sidebar of today.

## Open questions

Blocked on spec 6.1 and 6.2. Do not start before the owner answers both.

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Open `/`. The Threads view and the new thread page show, with no console error.
2. Start a run of `echo` from the page. The thread page opens, and the run streams to its end.
3. Open `/dashboard`. Home shows as before. Compare one screenshot with `main`.
4. Press `N` on a dashboard page. The new thread page opens in the Threads view.
5. Open the command menu and pick Home. `/dashboard` opens.
6. Reload on each URL of spec section 2. Each page opens.
7. `bun preflight` passes.

## Tests

No new test. The manual start test already guards "a manual start opens the live run and it streams to Success". Update it to start from the new page, so the suite keeps its size.

## Dependencies

Issue 01.

## Time

About 40m after the two answers.
