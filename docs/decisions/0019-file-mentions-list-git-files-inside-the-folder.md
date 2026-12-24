# 0019: File mentions list the git files inside the folder

Status: the owner picked the four recommended options on 2026-12-23. The Mac part is built in thread screens issue 18. The phone part follows in its own change.

## Question

The `@` list of the composer shows threads. Each comparable product also shows the files of the folder that the agent works in. Which files does the list show, what does it do with a link, which devices get it, and what ranks the rows?

## Decision

| Topic | Pick | What it means |
|---|---|---|
| Which files | Not ignored | The files of the thread's place folder that git does not ignore: tracked and untracked, less the ignored ones. A folder that is in no work tree honors its `.gitignore` too |
| Links | Inside only | A link shows only when its real path is inside the folder, with no `.git` part, and is a file or a folder. The list never goes into a link |
| Devices | The Mac and the phone | The Mac reads the runner socket. The phone reads the hub, which asks the runner over the line (a later change) |
| Ranking | fuzzysort 4.0.2 | The runner ranks the rows, at most 50. The web bundle does not grow, and each app gets the same rows |

- A pick puts the path in the message as text, not as a chip. So no message of the protocol changes.
- git runs with the safe config of the runner and no trace2 target. An agent can write `.git/config`, and a file system monitor in it would run as the owner.
- At most 25,000 paths, 8 MiB of git output and 5s. One list of each folder is kept 10s.
- The protocol is thread protocol spec section 5.25. The screen is thread screens spec section 5.17.

## The data

The sources were read on 2026-12-23.

| Pick | Claude Code | Codex | T3 Code | Zed | Cursor |
|---|---|---|---|---|---|
| Which files | `respectGitignore`, default `true`: the `@` picker leaves out `.gitignore` matches ([settings reference](https://code.claude.com/docs/en/settings-reference#respectgitignore)) | `respect_gitignore: true`, with `require_git(true)`. Hidden files show ([file-search lib.rs](https://github.com/openai/codex/blob/main/codex-rs/file-search/src/lib.rs)) | Drops the paths of `git ls-files --others --ignored --exclude-standard --directory` ([WorkspaceSearchIndex.ts](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/workspace/WorkspaceSearchIndex.ts)) | The file finder hides ignored files by default (`include_ignored: "smart"`), but `file_scan_inclusions` defaults to `[".env*"]` ([all settings](https://zed.dev/docs/reference/all-settings)) | `.gitignore`, `.cursorignore` and a default list ([ignore files](https://cursor.com/docs/context/ignore-files)) |
| Links | Not documented | Follows every link: `follow_links(true)` | Keeps a link only when its real path is inside the workspace, not in `.git`, and a file or a folder. Never goes into it | Lists a link to an outside folder, and scans it only when the owner opens it ([worktree.rs](https://github.com/zed-industries/zed/blob/main/crates/worktree/src/worktree.rs)) | Not documented |
| Devices | The desktop `@` picker lists the files of a cloud session too ([desktop](https://code.claude.com/docs/en/desktop#add-files-and-context-to-prompts)) | Not found beyond the local folder | The phone app lists the files of the paired machine ([use-composer-command-menu.ts](https://github.com/pingdotgg/t3code/blob/main/apps/mobile/src/features/threads/use-composer-command-menu.ts)) | Remote development lists the files of the SSH host ([remote development](https://zed.dev/docs/remote-development)) | Not found for Cloud Agents |
| Ranking | Not documented | nucleo, 20 rows | The fff native index | Its own `fuzzy` crate ([crates/fuzzy](https://github.com/zed-industries/zed/tree/main/crates/fuzzy)) | Not documented ([mentions](https://cursor.com/docs/context/mentions)) |

- All 5 hide git-ignored files by default. Zed indexes `.env*` files anyway.
- Only T3 Code states a rule for links, and it is the rule picked. Codex follows every link, so its list can show the files of other folders.
- 2 of 5 list the files of another machine from another device: T3 Code (the phone) and Claude Code desktop (cloud sessions).
- None of the 5 uses a JavaScript matcher. In JavaScript, fuzzysort has the most weekly downloads: 23,671,944, against fuse.js 20,786,861, fzf 3,827,610 and @leeoniya/ufuzzy 652,881 (npm, 2026-12-16 to 2026-12-22).
- fuzzysort 4.0.2: MIT, no dependencies, no install script, 10,994 bytes gzip. It was published on 2026-08-13, so it passes the 7-day release age of `bunfig.toml`.
- Measured with git 2.54.0: a `core.fsmonitor` script in the folder's `.git/config` ran on a plain `git ls-files`, and a `trace2.eventTarget` in the global config made it write a file. With the safe config and no trace2 target, neither happened.
- Measured: `ls-files` took 22-28ms for the 1,724 paths of this repository. 25,000 `lstat` calls took 231ms cold and 28-29ms warm (Bun 1.4.5).

## Consequences

- A secret file that git ignores, such as `.env`, never shows in the list by name.
- A file that git does not ignore shows, also when the agent made it. The list shows a path, not the text of the file.
- A large folder shows the rows of its first 25,000 paths, and the answer says so with `truncated`.
- The runner gets one more dependency.

## What can reverse it

Each pick is a two-way door. The path is new, a reader that does not know it never calls it, and the runner keeps no state for it past 10s. Another ranking or file rule changes only the runner.
