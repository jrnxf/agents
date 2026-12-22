# The repository list and the trust mark

Status: built in PR 549.

Wave 6. Spec: [the runner](../spec.md), rule 9, sections 5.11 and 5.16, and the owner's pick of question 7.5 (section 6, the picks of the second round). Thread screens: [the screens of a thread](../../thread-screens/spec.md), section 5.13.

## What

1. The protocol additions of spec section 5.15 that this issue needs, in `chat/protocol/`:
   - The refusal code `folder_untrusted` in `REFUSAL` of `chat/protocol/commands.ts`.
   - The schemas of the four repository paths: an item of the list (`id`, `folder`, `repository` or null, `trusted`, `addedAt`, `trustedAt` or null, `exists`), the body of `POST` (`{folder, trust}`) and the body of `PATCH` (`{trust}`).
2. The table `repositories` of spec section 5.16, in `runner/store/schema.ts`, with a new schema version in `runner/store/migrate.ts`. The folder is unique.
3. The marks of the first start of this round, in the same migration step. It adds the `realpath` of each folder of the places of the threads in the store to the list, with a mark. It skips the home folder and each folder that holds it, such as `/Users`, because a mark there would trust each folder below it. The step runs one time, when the store reaches the new version, so it never marks a folder again.
4. A module `runner/repositories/` that owns the list and the rule:
   - `add(folder, trust)`: the folder must exist. Store its `realpath`. Read the repository with `git remote get-url origin`, as `owner/name`, or null. The same folder again changes only the mark.
   - `trusted(folder)`: true when the `realpath` of the folder, or a folder above it, has a mark. A folder above is a whole part of the path: `/a/b` does not cover `/a/bc`.
   - The list, with `exists` from a `stat` of each folder at each read.
5. The four paths on the socket, in `runner/server/server.ts`: `GET` and `POST /v1/repositories`, `PATCH` and `DELETE /v1/repositories/:id`, as the table of spec section 5.11 says. A `DELETE` keeps the threads of the folder.
6. The check in `runner/thread/host.ts`. At `thread.create`, before any write, the thread host refuses a folder that is not trusted with `folder_untrusted` ("Trust this folder on the Mac first."). A `thread.create` in a trusted folder that is not on the list adds it, with no mark of its own. The thread host stores the `realpath` of the folder in the place, so the check and the run use the same folder.
7. A thread with no folder (spec section 5.11, "A thread with no folder"). It runs in the home folder (`runner/main.ts`, where it sets `cwd`), and it needs no mark. The Claude driver passes `settingSources: ["user"]` only for such a thread, and `["user", "project", "local"]` for each other thread.

## Why

A hook or an MCP server of a repository runs code on the Mac on the first turn. An SDK session shows no trust dialog (spec section 2). The owner picked that the runner keeps the mark and enforces it. So one check covers the Mac, the phone and each agent that starts a thread. No device can trust a folder through the hub (spec section 5.11).

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- Rule 9: "**Only the Mac sets trust.** A trust mark changes only through the socket. No command and no hub frame sets one."
- Section 5.11, the rule: "A folder is trusted when it or a folder above it has a mark. A worktree that the runner made is trusted when its main checkout is trusted (section 5.12). The thread host refuses `thread.create` in a folder that is not trusted, with `folder_untrusted` ("Trust this folder on the Mac first."). The refusal holds for a command from the app and from the hub. A command cannot set the mark (rule 9). So the phone starts a thread only in a trusted folder, and no device can trust a folder through the hub."
- Section 5.11, the paths: "The paths, on the socket only".
- Section 5.7: "It is a security boundary: a person who can send a command to the runner can run code on the Mac."

Checks:

- `thread.create` in a folder with no trust mark is refused with `folder_untrusted`. The test sends it to the thread host as the app does (the socket path) and as the line to the hub will (`command` of the runner core). The store holds no row of the thread after it (spec section 9, item 10).
- No command sets a mark: a `thread.create` or a `thread.update` with a field that names a trust mark changes no row of `repositories` (spec section 9, item 10).
- A folder below a marked folder is trusted. A folder whose path only starts with the same letters (`/a/bc` next to a mark on `/a/b`) is not.
- A link to a folder outside a marked folder is checked at its real path, and is refused.
- A store of the first round, opened by this version, holds a mark for each folder of its threads.
- A child thread that a tool starts in a folder that is not trusted is refused too.
- A first-round thread in the home folder gives no mark on the home folder or on a folder that holds it.
- A thread with no folder does not start an MCP server from `~/.mcp.json`. It does not run a `SessionStart` hook from `~/.claude/settings.local.json`, the local settings of the home folder. The driver test that pins `["user", "project", "local"]` (`runner/drivers/claude/driver.test.ts`) gets a case for `["user"]`.
- `bun preflight` passes.

## Tests

1. "a thread from the hub starts in a folder that the owner never trusted"
2. "a command sets a trust mark"
3. "a link inside a trusted folder trusts the folder it points to"
4. "a folder whose name starts like a trusted folder is trusted"
5. "an old thread stops at the trust dialog after the update"
6. "an old thread in the home folder trusts each repository"
7. "a thread with no folder runs the MCP servers of the home folder"

## Files

New: `runner/repositories/list.ts`, `chat/protocol/repositories.ts`. Changed: `runner/store/schema.ts`, `runner/store/migrate.ts`, `runner/server/server.ts`, `runner/thread/host.ts`, `runner/core/core.ts`, `runner/main.ts` (the `cwd` of a thread with no folder), `runner/drivers/claude/driver.ts` (its `settingSources`), `runner/drivers/claude/driver.test.ts`, `chat/protocol/commands.ts`, `chat/protocol/index.ts`.

## Dependencies

Inside this spec: issue 08 (the server on the socket). Issue 13 builds the trust of a worktree on this issue.

Across specs: the screens are the desktop shell spec ("Add a repository") and the thread screens spec (the dialog "Trust this folder?"). The list and the marks through the hub belong to the hub copy spec (spec section 5.11, "Through the hub"). Until then, the phone keeps the fallback of the thread screens spec.

## Picks

This is cheap to undo, so the builder builds it as written.

1. **A place with no folder.** Spec section 5.11 and section 6 (reversible pick 12) record it. Such a thread needs no mark and loads only the user settings. A mark on the home folder would trust each folder below it. The other way is to refuse such a thread until the owner trusts the home folder, which trusts each repository below it too.

## What it does not do

- The trust of a worktree: issue 13.
- A per-repository setting, such as the default mode or "resume a cut turn": the settings of the desktop shell.
