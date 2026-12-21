# The repository marks

Status: built in PR 398.
The desktop shell spec (section 5.15) keeps the repository marks.

Wave 2 or 3, beside issues 03 to 05. Migration, job. Spec: [the Needs you sidebar](../spec.md), 4.7 and decision 7.

## What

1. A `repository_marks` table, in one migration at the next free number. Key `repository`. Columns `source` (`upload` or `repo`), `media_type`, `bytes`, `path` and `checked_at`.
2. The lookup job. It reads `favicon.svg`, `public/favicon.svg` and `app/icon.svg`, in that order, on the default branch, with the GitHub App client that the service has (contents read). It runs when a thread first names a repository, then at most once a day. It stores the bytes, so the sidebar never waits for GitHub.
3. An upload wins over a file in the repository. A lookup never replaces an upload.
4. The image route: `GET /api/repositories/:owner/:name/mark`. It sends `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`.
5. The upload: `PUT` and `DELETE` of the mark. A PNG, JPEG or WebP of at most 256KB. Check the bytes with the image sniffing that attachments already use. Each write ends with a thread frame.
6. The upload control lives in Settings, in a Repositories row (decision 7).
7. The mark component of issue 01 shows the image in an `img` tag only, never inline. The two letters show until the image has loaded. The box stays 16px, so the row does not shift.

## Why

A mark lets the owner find a repository at a glance. An SVG from a repository is not trusted, so the route and the `img` tag keep it from running a script.

Why not the git mirror: a mirror exists only for a repository that a workspace run cloned. A fetch of a whole repository for one icon costs more than three small reads.

## Files

- `platform/db/migrations/`, `platform/db/schema.ts`, a new `platform/db/repository-marks.ts`.
- `platform/github/app.ts`: the file read, if the client has no helper for it.
- A new route file in `platform/http/routes/`.
- `web/src/routes/settings.tsx`: the Repositories row.
- The mark component of issue 01.

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Upload an icon for one repository in Settings. Its rows show it.
2. Point a second repository at one that has a `favicon.svg`. Its rows show it after the lookup.
3. Throttle the network and reload. The letters show first, then the image, with no layout shift.
4. Delete the upload. The rows go back to the repository file or the letters.
5. Light and dark, desktop width and the narrow sheet.
6. `bun preflight` passes.

## Tests

1. HTTP, the headers of the image route: "an SVG from a repository runs a script in the app".
2. HTTP: "an icon file in the repository wins over an upload".

## Dependencies

Issue 01, for the mark component. Decision 7 is made.

## Time

About 1h45m.

## What the build changed

1. The marks have their own read, `GET /api/repository-marks`, and their own live frame, `marks`. Each write ends with that frame, not a thread frame. Reason: the thread payload and the thread frame stay out of this slice, so it does not edit `threads.ts` beside issues 03 to 05. The read is in `page-reads.ts`.
2. The lookup is a sweep each minute, not a hook in the executor. It reads each repository that a thread names with no row, and each file row older than one day. So "when a thread first names a repository" means within about one minute. A failed read waits one hour: the row keeps the time in `failed_at`, and the sweep filters it in SQL, so failed repositories never hold the sweep window of 20. One sweep sends one `marks` frame for all its changes. A removal of an upload reads the files at once, and the stop of the service waits for that read.
3. A lookup that finds no file stores a row with no bytes, so that repository is read once a day, not each minute. The daily read of the same file updates only `checked_at`.
4. The table has one more column, `version`: a hash of the bytes. The app asks for `mark?v=<version>`, and that URL is cached as immutable.
5. The image route sends `default-src 'none'; style-src 'unsafe-inline'; sandbox` with `nosniff`. Inline styles stay, so an SVG that sets its colors in a style element still draws. No script runs.
6. A file of a repository must hold `<svg` and be at most 256KB. The check reads the whole file.
7. Settings lists each repository that a thread names, plus each one with a mark. The names come from a loose scan over partial indexes on the four repository columns (migration 0077): one index probe for each name, not a read of every run.
8. The sidebar thread list reads the marks on every page, also with no repository row, so the preload of `page-reads.ts` is always used.
