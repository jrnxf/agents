# The repository marks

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
