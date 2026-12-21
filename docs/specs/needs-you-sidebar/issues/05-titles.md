# The titles

Status: built in PR 398.
The desktop shell spec (section 5.15) keeps the generated titles.

Wave 4. Migration, job. Spec: [the Needs you sidebar](../spec.md), 4.6, decision 6 and risk 4.

## What

1. Title columns on the `threads` table of issue 03, in one migration at the next free number (0076): `title`, `title_source` (`template`, `task`, `result` or `owner`) and `title_at`. A null `title` shows the template title of the first run.
2. One function writes a title. It follows `platform/model-pick/sdk-call.ts`: one call on the host, no tools, a JSON schema that allows only a title, a 15s limit. The answer is one title of at most 60 characters. The model is Haiku, a constant in code.
3. The job runs at two times, after the run row exists:
   - At the start of the first run of a thread: a title from the task. No call when the run has no text, such as a scheduled run with no input. It keeps its template.
   - At the end of each run: a title from the task, the follow-up input and the result.
   - A call writes its title only when no newer title came while it worked (`title_at`). So a rename during a call wins.
4. The job never blocks a run. A failed or slow call keeps the title that is there.
5. A title with the source `owner` is locked. The job skips it.
6. The task text is data. The prompt says so.
7. The call uses the credential of the agent's pool, as the model pick does. Its spend counts in the budget of the agent. Each call is a row of a new `title_calls` table, which the budget sums with the runs and the model picks. A failed call has a row too.
8. Two routes: `PUT /api/threads/:chain/title` (Rename, which locks) and `POST /api/threads/:chain/title/generate` (which runs the call now and removes the lock). Each ends with a thread frame.
9. Every place that shows a thread title reads the new one: the sidebar, the feed, the thread page, the live stream and the command menu. The command menu shows the result of a run, as before. Its search reads the title, so the owner's name finds the thread.
10. "Generate a new title" (`T`) and Rename (`R`) join the action list of issue 04, after the main action. Rename is an inline field over the title line of the row, because a link cannot hold an input. Enter saves, Escape cancels, and a blur saves. An empty or unchanged name saves nothing.
11. A row shows a skeleton line while its title is in work, then the title fades in. The row keeps its height. The skeleton shows for the first title over a template title and for "Generate a new title". The title at the end of a run replaces a good title in place, with no skeleton.

## Why

A template title says which agent ran, not what the thread is about. The service writes it for every agent, so no agent changes (decision 6).

## Files

- `platform/db/migrations/`, `platform/db/schema.ts`, `platform/db/threads.ts`.
- A new title module next to `platform/model-pick/sdk-call.ts`, or in `platform/runs/`.
- `platform/http/routes/threads.ts`: the two routes.
- `web/src/components/sidebar-panels.tsx`, and each place that shows a thread title.

## Acceptance check

1. On a local build with the fake service, with `chrome-devtools-axi`: rename a row, then end a run of that thread. The name stays. Pick "Generate a new title". A new title shows, and the lock is gone.
2. The row keeps its height while the title is in work, with no "Loading..." text.
3. One local run with the real model call on one thread: read the title and the time it took. Write both in the pull request.
4. Light and dark, desktop width and the narrow sheet.
5. `bun preflight` passes.

## Tests

1. Unit, with a fake model call: "a generated title replaces the name that the owner typed".
2. Unit, with a fake model call: "a title call that fails stops the run".

## Dependencies

Issue 03, for the `threads` table. Issue 04, for the action list.

## Time

About 2h.
