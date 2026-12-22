# Spec: the review of changes

Status: draft. The owner decided the scope of this screen on 2026-12-21 (section 6.1). Section 6.2 holds the reversible choices of this draft. Section 7 holds seven questions: open, the owner picks. Nothing in it is built. The issue files come after the picks.
Date: 2026-12-22.

This spec covers the review screen of the changes of one thread. It builds on [the thread protocol](../thread-protocol/spec.md), [the runner](../runner/spec.md), [the desktop shell](../desktop-shell/spec.md), [the screens of a thread](../thread-screens/spec.md), [the notes spec](../notes/spec.md) and [tools for threads](../thread-tools/spec.md). The screens of a thread name it as later work in a spec of its own (thread screens, section 5.11 and section 10). The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Decision [0013](../../decisions/0013-product-scope.md), item 3, keeps a diff view in the app. The Changes section of the thread panel lists the changed files and their counts, but it shows no line of a diff (thread screens 5.7). Its "Open PR" button opens GitHub, and a file row opens nothing until this screen exists (thread screens 5.11).

This spec gives:

- **The review screen**: where it opens, the file list, and the diff of each file in a unified or a split view.
- **Three sources**: the branch against its base, the uncommitted changes, and the last turn.
- **Notes on lines**, which go into the composer as the notes spec says.
- **The pull request actions** of tools for threads in the head of the screen.
- **A runner read for the text of a diff**, which the wire does not carry today.

The spec is a success when all of these are true:

1. The owner clicks a file row in the Changes section. The review opens at that file, in the same source as the panel.
2. The owner switches to "Last turn" and sees only what the last turn of the agent changed, with no commit in that turn.
3. The owner selects three lines, writes a note, and sends it with a message. The agent gets the file, the lines and the source of the diff.
4. A lock file of 40,000 lines shows its head and counts, and loads its diff only on a click. The screen stays responsive.
5. The owner merges the linked pull request from the head of the screen, now or when the checks pass, with the same buttons as the thread panel.

## 2. Facts

### 2.1 The code and the wire

| Fact | Where |
|---|---|
| `PlaceChanges` has two views of files: `uncommitted` (the work tree against `HEAD`) and `branch` (the work tree against the merge-base, with `base`). The comment says a later view, such as the last turn, is one more optional field | `chat/protocol/session.ts` (`PlaceChanges`, `PlaceFile`) |
| Each view holds at most 200 files (`PLACE_FILES_CAP`). A file has a path, a status, counts, and marks for "binary" and "not counted" | `chat/protocol/session.ts` line 253 |
| The runner reads the changes with git, with a limit of 2s for each read (`CHANGES_LIMIT_MS`). It counts lines of a file up to 8 MB, and up to 32 MB in all | `runner/thread/changes.ts` lines 31 to 44 |
| No frame and no route carries the text of a diff. The session frame carries only the file list and the counts | `chat/protocol/session.ts`, `runner/server/server.ts` |
| Each log entry carries the id of its turn (`turn: "t1"`). The queue keeps the turn that runs now | `runner/store/store.test.ts`, `runner/thread/snapshot.ts` |
| The Changes section draws a `FileRow` for each file and a switch labelled "Changes to show" for Branch and Uncommitted | `web/src/components/thread/thread-panel.tsx` (the Changes section) |
| A diff note has an anchor of kind `diff`: `file`, `side`, an optional `startSide`, `start`, `end`, `source` and `lines`. `source` is `{ seq }` for a tool entry, or `{ commit }` for "a branch diff for the review screen" | Notes spec 5.4 and 7.5 |
| The pull request buttons send `pr.merge` with `when` of `now`, `green` or `off`, and `pr.ready`. Open PR 543 adds `pullRequestAction`: the panel shows "Merge #n" when the pull request can merge now, "Merge when green" while checks run, and "Merges when green" once it is set. A click on the last takes it back | Tools for threads 5.9, `chat/client/thread-panel.ts` in PR 543 |
| The desktop shell uses j and k only in the full list, and ⌘⇧] and ⌘⇧[ for the next and previous thread | Desktop shell 5.16 |

### 2.2 The products

Each source below was opened on 2026-12-21 or 2026-12-22. "Not found" means that no source was found, not that the product lacks the part.

| Product | What it does | Source |
|---|---|---|
| Codex app | A review pane, "Open review tab" on Ctrl+Shift+G. Scopes: Unstaged (the default), Staged, Commit, Branch and Last turn, which is "the most recent assistant turn". A note on a line: hover the line, then the + button. "Toggle file tree" on ⌘⇧E | [Code review](https://learn.chatgpt.com/docs/code-review?surface=app), [Commands](https://learn.chatgpt.com/docs/reference/commands.md) |
| T3 Code | The Diff pane in the right panel, with a picker of each turn, uncommitted, the branch against its base, and the last 100 commits. "A turn's diff shows only that turn's own edits, commits, and conflict fixes." It snapshots the work tree into a private git ref at each turn (a temp index and `git add -A`) and compares two snapshots. It sends one patch text for a turn, cut at 10,000,000 bytes with a marker | [Diffs](https://raw.githubusercontent.com/pingdotgg/t3code/main/docs/user/diffs.md), `apps/server/src/checkpointing/CheckpointStore.ts`, `CheckpointDiffQuery.ts`, `apps/server/src/vcs/VcsDriver.ts` line 65 |
| Claude Code desktop | A click on the line counts in the Changes card, or ⌘⇧D, opens a diff pane. The pane can pop out into a window. "Merge when ready" turns on GitHub auto-merge. A note: "click the + that appears beside its line number" | [Desktop](https://code.claude.com/docs/en/desktop) |
| Conductor | A diff viewer on ⌘⇧D, unified. "Comments can point at changed lines". Where the viewer sits is not stated | [Diff viewer](https://www.conductor.build/docs/reference/diff-viewer) |
| Vibe Kanban | A Changes panel in the main area, side by side, with a file tree, a filter, and expand or collapse all. It streams one record for each file with the whole old and new text, and leaves the text out past 200 MB in all | [Changes](https://vibekanban.com/docs/workspaces/changes), `crates/services/src/services/diff_stream.rs` line 95, `crates/utils/src/diff.rs` |
| Zed | "Review Changes" (Shift-Ctrl-R) opens a tab of all changed hunks. `editor: go to hunk` and `editor: go to previous hunk` exist with no default key. The Git panel is flat, with a Tree View switch. The agent panel can accept or reject each hunk | [Git](https://zed.dev/docs/git), [Agent panel](https://zed.dev/docs/ai/agent-panel) |
| GitHub | The "Files changed" tab, a full page with a file tree and "Filter changed files". Limits: 300 files in a diff, 20,000 lines or 1 MB in a pull request, 20,000 lines or 500 KB in a file. A large file loads behind "Load diff". Auto-merge shows only when the pull request cannot merge now, and then "Disable auto-merge" shows. `?` lists the keys of the page | [Repository limits](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits), [Filtering files](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/filtering-files-in-a-pull-request), [Auto-merge](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/automatically-merging-a-pull-request), [Keyboard shortcuts](https://docs.github.com/en/get-started/accessibility/keyboard-shortcuts) |

Not found: the "last turn" of Claude Code desktop, Conductor, Vibe Kanban and Zed. The keys between files and hunks of Codex, T3 Code, Claude Code desktop, Conductor and Vibe Kanban. The large-file rules of Codex, Claude Code desktop, Conductor and Zed.

## 3. Terms

- **Review**: the screen of this spec. It shows the diff of each changed file of one thread.
- **Source**: what the diff compares. "Branch", "Uncommitted" or "Last turn".
- **Base**: the commit of the old side of a source. The merge-base for Branch, `HEAD` for Uncommitted, the snapshot at the start of the turn for Last turn.
- **Hunk**: one run of changed lines with its context lines.
- **Snapshot**: a git commit of the whole work tree, which the runner makes and keeps under a private ref. It is not a commit on the branch.

## 4. Rules

1. **The review never changes the work tree.** No stage, revert, accept or reject (section 6.1). A snapshot writes only objects and a private ref, never the index or a branch.
2. **One source, two places.** The panel and the review show the same source. A switch in one sets the other.
3. **The file list comes from the session frame.** The review reads the text of a diff on its own read, and never reads the file list a second time.
4. **A large diff never blocks the screen.** Each file loads on its own, and a file past the cap waits for a click.
5. **A note holds what the agent needs.** The anchor names the file, the lines and the base, and holds the copy (notes spec, rule 1).

## 5. Design

### 5.1 The parts

| Part | Where |
|---|---|
| The review screen, its head, the file list and the diff view | `web/src/components/review/` (new) |
| The source switch, shared with the Changes section | `web/src/components/thread/thread-panel.tsx` |
| The parse of a patch into hunks and lines, with old and new line numbers | `chat/client/` (new). The notes spec adds `oldLine` to `DiffLine` for tool diffs, and this parse gives the same shape |
| The diff read of one file | `runner/thread/changes.ts` and a new route in `runner/server/server.ts` (question 7.6) |
| The snapshot of each turn, for Last turn | `runner/thread/` (new), at the start and the end of each turn (question 7.2) |
| The view `turn` in `PlaceChanges` | `chat/protocol/session.ts`, through a protocol issue. This spec does not edit the protocol spec |

### 5.2 Where the review opens

The review opens beside the conversation, in place of the thread panel, as a wide pane (question 7.1, pick). The conversation stays on the left with the composer, because a note on a line goes into the composer tray (notes spec 5.7).

It opens from:

- A click on a file row in the Changes section. The review opens at that file, in the source of the panel.
- A "Review" button in the head of the Changes section, beside "Open PR". It opens at the first file.
- The palette, "Review changes", and the key ⌘⇧D (section 5.9).

Esc, or the close button in the head, closes the review and shows the thread panel again. The review keeps the file and the scroll place of each thread while the app runs.

### 5.3 The head

From left to right:

1. The source switch: "Branch", "Uncommitted", "Last turn" (section 5.4).
2. The counts of the source: `+n −n` and "n files".
3. The view switch: "Unified", "Split" (section 5.6).
4. The pull request actions (section 5.8).
5. The close button.

At a narrow width the counts hide first, then the view switch goes into a menu.

### 5.4 The sources

The switch has three choices. Branch is the default, as in the Changes section (thread screens 5.7).

- **Branch**: the work tree against the merge-base with the base branch. It holds the commits of the branch and the uncommitted changes. With no base branch, the switch hides Branch, and Uncommitted is the default.
- **Uncommitted**: the work tree against `HEAD`.
- **Last turn**: what the last turn changed, from the snapshot at its start to the snapshot at its end (question 7.2). While a turn runs, its end is the work tree now, and the head says "Running". With no turn yet, the switch hides Last turn.

A turn with no change shows "No changes in the last turn." The other empty texts are the ones of the panel: "No changes yet." and "Each change is committed."

### 5.5 The file list

A column on the left of the review, with the same rows as the Changes section (`FileRow`): the name, a "new" or "deleted" mark, the folder, and the counts. A filter field on top narrows the list by path. The row of the file in view shows as current. A click scrolls the diff to that file.

The list shows at most 200 files, then "n more files", as the panel does. The diff view shows the same files. At a width under 720px, the list folds into a menu in the head.

### 5.6 The diff view

All files of the source in one scroll, in the order of the list. Each file has a head that sticks to the top while its diff is in view: the path, the counts, a fold button, and "Copy path".

- **Unified**: one column, removed lines then added lines, with the old and new line numbers in two gutters.
- **Split**: two columns, the old file on the left and the new file on the right, with the lines of a hunk side by side.
- The view switch holds for each thread on this device. Unified is the first view.
- Each hunk shows 3 lines of context. A bar between hunks says "Show 20 more lines", and "Show all" at a gap of 40 lines or fewer.
- Code has syntax colors from the language of the file name. A file with no known language shows plain text.
- A renamed file shows "old path → new path" in its head, and the diff of its text when it changed.
- Before a file loads, its diff shows a skeleton of 6 rows at the height of the rows, never a text such as "Loading". After 15s, a retry notice takes the place of the skeleton at the same height.

### 5.7 Notes on lines

A note on lines works as the notes spec says for a diff in a tool step (notes spec 5.4, 5.6 and 5.7):

1. A hover on a line shows a + in its gutter. A click on it, or a drag over the gutter of several lines, selects them.
2. The popover takes the text. "Add note" puts a chip in the composer tray, and a numbered mark on the last line of the range.
3. The draft notes of the composer show in the diff, under their last line, as long as the draft holds them. A click on a chip scrolls the review to its lines.

The anchor is the `DiffAnchor` of the notes spec: `file`, `side`, `startSide`, `start`, `end`, `lines`. Its `source` names the source and the base of the review (question 7.7). A range can cross hunks only within one file.

A sent note keeps its anchor in the log. A click on it in the bubble opens the review at its file and lines when the source still holds them. Else the bubble shows the copy, as the notes spec says.

### 5.8 The pull request actions

The head shows the same pull request actions as the thread panel, from the same `pullRequestAction` (tools for threads 5.9, PR 543), so the two never disagree (question 7.5):

- "Merge #n" when the pull request can merge now. It sends `pr.merge` with `when: now`.
- "Merge when green" while checks run or merge is blocked. It sends `pr.merge` with `when: green`.
- "Merges when green" once set, or "Merges when green on this Mac" for the runner's own mark. A click sends `pr.merge` with `when: off`.
- "Ready for review" for a draft. It sends `pr.ready`.
- "Open PR", with an external link mark, opens the pull request on GitHub.

With no linked pull request, the head shows no pull request action. With two linked pull requests, the head shows the one of the branch of the place, and a menu lists the other.

### 5.9 The keys

| Key | Action |
|---|---|
| ⌘⇧D | Open or close the review of the thread in view |
| j k | Next and previous file (question 7.4) |
| n p | Next and previous hunk (question 7.4) |
| u | Unified or split |
| Esc | Close the top layer, then the review |

Claude Code desktop and Conductor open their diff on ⌘⇧D (section 2.2). The shell does not use ⌘⇧D (desktop shell 5.16).

The one-key keys work only outside a text field and with no layer open (desktop shell 5.16). They join the one key table in `web/`, so the key list (⌘/) and the palette show them.

### 5.10 The diff read

The runner gives the text of one file of one source on a read (question 7.6, pick):

```ts
// GET /v1/threads/:id/diff?source=branch|uncommitted|turn&file=<path>
type FileDiff = {
  file: string
  /** The path before a rename. */
  oldFile?: string
  source: "branch" | "uncommitted" | "turn"
  /** The commit of the old side. */
  base: string
  /** The unified patch of the file, as `git diff` writes it, with 3 lines of context. Absent for a binary file or a file past the cap. */
  patch?: string
  binary?: boolean
  /** The file is past the cap. `patch` comes only with `all=1`. */
  large?: { lines: number; bytes: number }
}
```

- The app reads the files in view and the next 3, at most 4 at once, as the runner counts lines today (`COUNT_AT_ONCE`).
- "Show 20 more lines" reads the lines of the file at `base` or in the work tree, with `lines=<start>-<end>` on the same route.
- Each read has the git limit of 2s of `changes.ts`. A read past it gives an error, and the file shows the retry notice.
- The hub copy carries the route later, as it carries the other reads of the runner.

### 5.11 Large and binary files

A file loads its diff when it has 400 changed lines or fewer and its patch is 20 KB or less (question 7.3, pick). A larger file shows its head, its counts and a "Load diff" button. A file past 20,000 lines or 500 KB of patch shows "This diff is too large to show." and no button.

A binary file shows "Binary file" and the sizes of the two sides. A file that git marks as generated (`linguist-generated` in `.gitattributes`) or a lock file (`bun.lock`, `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`) shows folded, with its counts.

## 6. Decisions

### 6.1 Decided by the owner (2026-12-21)

| Decision | The data | Where in this spec |
|---|---|---|
| The same sources as the Changes panel: the branch against its base by default, and a switch to uncommitted | A default is stated by 2 of 6 products, and they differ. The panel picks Branch | 5.4 |
| "Last turn" as a third source | Codex app and T3 Code (2 of 6) | 5.4, question 7.2 |
| Notes on lines, per the notes spec | 5 of 6 products | 5.7 |
| Unified and split, with a switch | T3 Code has both. Conductor is unified, Vibe Kanban side by side. No majority | 5.6 |
| The pull request and merge actions of tools for threads | A pull request action: 3 of 6. A merge action: 2 of 6 | 5.8 |
| No stage, revert, accept or reject of a hunk | Stage or revert: Codex app only. Accept or reject: Zed only | Rule 1 |

The table is from section 6, decision 4, of the build plan. The products are the Codex app, T3 Code, Claude Code desktop, Conductor, Vibe Kanban and Zed.

### 6.2 Reversible choices of this draft

1. **All files in one scroll, with a sticky head for each file.** GitHub and Zed's review tab do this. A view of one file at a time hides the size of a change.
2. **A flat file list with the folder on each row, plus a filter field.** It reuses `FileRow` of the panel. GitHub and Vibe Kanban use a tree, and Zed and Codex a tree on a switch. A tree can replace the list later with no change to the wire.
3. **Unified as the first view.** The pane sits beside the conversation, so it is narrow. Conductor shows unified only. The owner's switch is kept for each thread on the device.
4. **3 lines of context, 20 more on each click.** `git diff` writes 3 by default. GitHub shows 20 more on each click of its expand bar (not verified this round).
5. **Syntax colors on the diff.** The app already colors code blocks with Shiki (`shiki` in `package.json`). The review uses the same highlighter, so code looks the same in a message and in a diff.
6. **The source switch is shared with the Changes section.** One choice in one place, so the counts of the panel match the review (rule 2).
7. **No pull request action with no linked pull request.** Tools for threads gives the owner no "open a pull request" button. The agent opens one with `pr.open`. A button that asks the agent can come later.

## 7. Questions: open, the owner picks

The rally page for these questions holds a mock of each option.

### 7.1 Where the review opens

| | Option | The data | Who does this |
|---|---|---|---|
| **Pick** | **A wide pane beside the conversation, in place of the thread panel** | The composer stays in view, so a note goes into its tray where the owner sees it. 4 of 6 agent products | [Codex app](https://learn.chatgpt.com/docs/code-review?surface=app) (review pane), [T3 Code](https://raw.githubusercontent.com/pingdotgg/t3code/main/docs/user/diffs.md) (Diff pane in the right panel), [Claude Code desktop](https://code.claude.com/docs/en/desktop) (diff pane), [Vibe Kanban](https://vibekanban.com/docs/workspaces/changes) (Changes panel in the main area) |
| | The whole main area, in place of the conversation | The most room for a split view. The composer and its tray hide while the owner writes notes | [GitHub](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/reviewing-proposed-changes-in-a-pull-request) ("Files changed", a full page), [Zed](https://zed.dev/docs/git) (a tab of the editor) |
| | A window of its own | Room on a second screen. The desktop shell has one window in the first build (desktop shell 5.2) | Claude Code desktop, as an extra: the pane "can pop out" |

Thread screens 5.11 calls the screen "the full-screen review". With the pick, this spec calls it "the review".

### 7.2 What "Last turn" compares

| | Option | The data | Who does this |
|---|---|---|---|
| **Pick** | **A snapshot of the work tree at the start and at the end of each turn, under a private ref** | It holds each change of the turn: an edit tool, a shell command, a formatter, a commit. It needs a git write of objects and a ref at each turn | [T3 Code](https://raw.githubusercontent.com/pingdotgg/t3code/main/docs/user/diffs.md) ("only that turn's own edits, commits, and conflict fixes", `CheckpointStore.ts`) |
| | The files that the edit tools of the turn touched, with the diffs of those tool entries | No git write. It misses each change that a shell command made (`sed`, a code generator, a formatter) | No product found |
| | The commits of the turn, from `HEAD` at its start to `HEAD` at its end | Plain git. A turn with no commit shows nothing, and most turns make no commit | No product found |

The Codex app has "Last turn" but does not say how it finds it. Not found for the others.

### 7.3 Large and binary files

| | Option | The data | Who does this |
|---|---|---|---|
| **Pick** | **Load a file of 400 lines and 20 KB or less. A larger one waits for "Load diff". Past 20,000 lines or 500 KB, show "too large"** | Each file loads on its own, so one lock file does not stop the rest. The numbers are GitHub's | [GitHub](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits) |
| | Cut the text at a cap, with a mark, and no button | One read for the source. The owner cannot see the rest of a cut file | [T3 Code](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/vcs/VcsDriver.ts) (10,000,000 bytes for a turn, with a marker) |
| | Show each diff in full, with no cap | Simple. A 40,000-line lock file freezes the view | No product found. [Vibe Kanban](https://vibekanban.com/docs/workspaces/changes) leaves the text out only past 200 MB in all |

### 7.4 Keys between files and hunks

| | Option | The data | Who does this |
|---|---|---|---|
| **Pick** | **j and k for the next and previous file, n and p for the next and previous hunk** | One-key keys, as the desktop shell's full list uses j and k. They work outside a text field only | No product found with documented keys for this |
| | ⌥↓ and ⌥↑ for the next and previous hunk, ⌥⇧↓ and ⌥⇧↑ for the file | They work in a text field too. They clash with the paragraph jump of macOS text | No product found |
| | No keys at first, only clicks and the palette | No clash. The owner moves with the mouse | [Zed](https://zed.dev/docs/git) has `editor: go to hunk` with no default key |

The data is weak. No product checked documents keys between files and hunks. The pick follows the shell's own keys.

### 7.5 The merge action while checks run

| | Option | The data | Who does this |
|---|---|---|---|
| **Pick** | **The same action as the panel: "Merge when green" while checks run, then "Merges when green", which takes it back on a click** | One code path, `pullRequestAction` of PR 543. The panel and the review never disagree | [GitHub](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/automatically-merging-a-pull-request) (auto-merge, then "Disable auto-merge"), [Claude Code desktop](https://code.claude.com/docs/en/desktop) ("Merge when ready"), [T3 Code](https://raw.githubusercontent.com/pingdotgg/t3code/main/docs/user/pull-requests.md) (auto-merge) |
| | A disabled "Merge" with the state of the checks | The owner comes back when the checks pass | Vibe Kanban says the checks should pass first, and the merge happens on GitHub. Conductor may block a merge while work is open (unverified) |
| | A menu with both "Merge when green" and "Merge now" | A merge that skips the checks is one click away. Branch protection refuses it in most repositories | No product found |

### 7.6 How the app reads the text of a diff

Costly: it is a new route of the runner, and the hub copy carries it later.

| | Option | The data | Who does this |
|---|---|---|---|
| **Pick** | **One read for each file, on demand, that gives the unified patch of that file** | The file list is already in the session frame (rule 3). A large file waits for a click (question 7.3). The patch is git's own text, so the runner adds no format | [GitHub](https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits) (each file loads on its own, a large one behind "Load diff") |
| | One read for the whole source, as one patch text | One round trip. A large source is slow, and a cut drops whole files | [T3 Code](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/checkpointing/CheckpointDiffQuery.ts) (`getTurnDiff` gives one `diff` string) |
| | A stream of one record for each file, with the whole old and new text | The app makes the diff and can expand context with no read. The bytes grow with the size of the file, not of the change | [Vibe Kanban](https://github.com/BloopAI/vibe-kanban/blob/main/crates/utils/src/diff.rs) (`old_content`, `new_content`) |

### 7.7 What the source of a review note names

Costly: the source goes into `user.message` and stays in the log (notes spec, rule 3). The notes spec gives `{ commit }` for a branch diff, but Uncommitted and Last turn have no commit on the new side.

| | Option | The data | Who does this |
|---|---|---|---|
| **Pick** | **A new source of the review: `{ review: "branch" \| "uncommitted" \| "turn", base, head? }`. `base` is the commit of the old side. `head` is set when the new side is a snapshot** | The agent can run `git diff <base> -- <file>`. The bubble knows which source to open. It grows the union of the notes spec with one optional kind | [GitLab](https://docs.gitlab.com/api/discussions/) (a position holds `base_sha`, `start_sha` and `head_sha`) |
| | `{ commit }` with the base commit of each source | No change to the notes spec. A note on uncommitted work reads as a note on `HEAD`, and the bubble cannot tell the source | [GitHub](https://docs.github.com/en/rest/pulls/comments#create-a-review-comment-for-a-pull-request) has one `commit_id`, the head of the pull request |
| | No source for a review note, only the file, the lines and the copy | The smallest shape. The agent gets no base, so it cannot tell what the lines compare | [Vibe Kanban](https://github.com/BloopAI/vibe-kanban/blob/main/packages/web-core/src/shared/hooks/useReview.ts) (a file, a line and a side) |

The pick needs one line in notes spec 5.4. The issue of this spec makes it, with the build of the notes spec.

## 8. Waves

1. **The diff read and the view.** The route of section 5.10, the parse in `chat/client/`, and the review with Branch and Uncommitted, the file list, the unified and split views, and the large-file rules. It opens from the file rows.
2. **Last turn.** The snapshots of question 7.2 and the `turn` view of `PlaceChanges`, through a protocol issue.
3. **Notes and actions.** Notes on lines with the source of question 7.7, after the notes build. The pull request actions, after PR 543 lands. The keys.

## 9. Done when

1. A click on a file row opens the review at that file, in the source of the panel, and the counts match.
2. Last turn shows a change that a shell command made in a turn with no commit.
3. A note on three lines reaches the agent with the file, the lines, the base and the copy, and survives a reload.
4. A source with a 40,000-line lock file opens with the rest of its files in view in under 1s on the owner's Mac, and the lock file waits for "Load diff".
5. The merge buttons of the review and of the panel show the same text at each state of the checks.
6. No action of the review changes the work tree, the index or a branch. A test reads `git status --porcelain` and the refs before and after a session of the review.

## 10. Out of scope

- Stage, revert, accept or reject of a hunk (section 6.1).
- A diff of a commit picked from the history, or of two turns. T3 Code has the last 100 commits. A later source is one more field of `PlaceChanges`.
- Review comments on GitHub. A note goes to the agent, not to the pull request.
- An image diff of a binary file.
- A button that asks the agent to open a pull request (section 6.2, item 7).
- The phone. The phone app starts later (decision 0009).
