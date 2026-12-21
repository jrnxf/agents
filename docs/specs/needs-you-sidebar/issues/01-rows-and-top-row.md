# The rows and the top row

Status: built in PR 398.
The desktop shell spec (section 5.15) replaced the rows and the top row with the thin sidebar (PR 466).

Wave 1. Spec: [the Needs you sidebar](../spec.md), 4.1, 4.3 and decisions 2 and 4.

## What

1. The top row: Search (`⌘K`), an empty place for the order menu of issue 02, and "New thread" as an icon button. The `N` key stays on it. Remove the brand row.
2. The service adds two fields to each thread of `ApiThread`:
   - `need`: the kind (`answer`, `offer` or `failed`), the time it began, and for an offer its button label and target agent.
   - `where`: the repository, the branch and the pull request, from the sources of spec 4.3. When none has one, the agent id and the trigger kind.
3. The webhook subject (decision 4). A webhook `select` may return an optional subject with its group key: a repository, a branch and a pull request number, each optional. The service stores it on the run, in one migration. The `where` field reads it after the workspace.
4. The Needs you rows lead the thread panel, with no header, in the two-line "quiet" shape:
   - Line 1: the mark, the repository and the branch or pull request in grey, then the state word (Answer, Offer or Failed), its icon and its age.
   - Line 2: the title.
   - A row with no repository shows the agent and how its run started ("nightly on schedule").
5. Color on the state words only: Answer in the attention color, Failed in the destructive color. Classes only, with the tokens `attn`, `destructive` and `live` that exist.
6. The mark: two letters on a color from a hash of the repository name, in a fixed 16px box. Issue 06 adds the image.
7. The other threads keep the list of today until issue 03.
8. The browser reads the need from the service. Remove the two reads that work it out in the browser.

## Why

The rows are the core of the mock. The service names the need once, so the browser does not guess it from two reads. The subject gives a webhook row a branch that it has no other way to get.

## Choices this issue makes

- The subject rides on `withGroupKey` as an optional third value, next to the group key. The issue label trigger already sets a repository there, so the two share one path. Reversible: no agent has to use it.
- The subject is three nullable columns on `runs`, not a new table. A run has at most one subject.

## What the build changed

- The newest run gives the state word: Answer, then Failed, then Offer. One rule in `platform/db/threads.ts` names the need, and the needs-you view uses the same rule.
- A pull request that a webhook `select` named wins over the branch of the workspace. The place reads, in order: the pull request of the thread, a pull request in the subject, the workspace, then the subject or the repository of the run, then the agent.
- The subject comes from any grouped `select`, not only the issue label trigger. It is a label for the row only. It gives the run no repository to work in.
- The offer buttons leave the row. They move to the row menu of issue 04. The Overview and the run page keep them.
- The need of an offer names its run, its button label and its target agent. The label and the agent come from the registry, so each is null when the agent is gone.
- An age under one minute reads "now", as the sidebar clock ticks once a minute.
- New Thread shows its name and key in a `title`, as the mock does, not in a tooltip.

## Files

- `web/src/components/shell.tsx`, `web/src/components/sidebar-panels.tsx`: the top row and the rows.
- `platform/http/api-types.ts`: `need` and `where` on `ApiThread`.
- `platform/db/threads.ts`: the two fields, in Drizzle.
- `platform/define/triggers.ts`: the subject on the grouped input.
- `platform/db/migrations/`: the subject columns, at the next free number.

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Start a run that waits, one that fails, and one that passes with an offer. Each row shows its state word, its icon and its age.
2. Only the state words have color. The title line has none.
3. A row of an agent with no workspace shows the agent and how its run started.
4. Check each of the four states in light and dark, at the desktop width and in the narrow sheet. Look at the spacing pixel by pixel against the mock.
5. Press `N`. The new thread page opens. Press `⌘K`. Search opens.
6. The two browser tests that use the sidebar still pass.
7. `bun preflight` passes.

## Tests

1. Database, `platform/db/threads.test.ts`: "a thread with an open offer and a failed newer run shows the wrong state word".
2. Database: "a webhook run whose `select` named a pull request shows no branch in its row".

## Dependencies

None.

## Time

About 1h30m.
