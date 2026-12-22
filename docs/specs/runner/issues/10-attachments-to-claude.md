# Attachments to the Claude driver

Status: built in PR 560.

Wave 7. Spec: [the runner](../spec.md), rule 8, section 5.9 ("What the driver gets" and "The capability"), and the reversible picks of the second round (items 2 and 3).

## What

1. The copies. Before the thread host gives a draft to the driver, it makes a copy of each attachment in `threads/<thread>/files/<first 12 hex of the id>/<name>` of the data folder. It uses `clonefile` on APFS and a plain copy elsewhere. The same copy for the same id and name is made one time. The driver gets each reference with the path of its copy and its media type.
2. The message builder. `platform/runtime/message.ts` is pure. Move `messageText` and `messageContent` to `chat/server/`, with the types `ImageBlock` and `MessageAttachments` that they import from `platform/runtime/runner.ts`. The host imports all four from there. The Claude driver builds each user message with them, the prompt and each steer:
   - An image that fits the API (5 MiB and 8,000 px a side) goes as a base64 image block, before the text.
   - Each other file, and each larger image, goes as one line: `Attached: <name> (<size>) at "<path>"`.
   - The text block is last.
   - A PDF goes by its path, not as a `document` block (the reversible pick of the second round, item 2).
3. The Claude driver passes `threads/<thread>/files` in `additionalDirectories`, so the agent can read the copies in each permission mode.
4. The capability. The `session` frame of a thread whose driver takes files says `can.attachments: {kinds: ["image", "file"], maxBytes: 52428800, maxImageBytes, maxMessageBytes, maxFiles}`. Add the three optional fields to `chat/protocol/session.ts` (spec section 5.15). A thread whose driver takes no files keeps `can.attachments: false`.
5. The end of the two refusals. The Claude driver drops `noAttachments`. The thread host keeps `attachments_unsupported` only for a driver that takes no files (issue 09, item 7).
6. A `thread.delete` removes `threads/<thread>/files` in the same step as its rows (spec section 5.9, "The sweep").
7. A new recording in `tests/fixtures/sdk`, made as its `README.md` says: one message with a small PNG and a one-page PDF, on Haiku. The agent reads the PDF with its Read tool.

## Why

Spec section 1, success item 5: the owner attaches an image and a PDF on the Mac. The agent sees the image and reads the PDF. The owner opens both again from the log. Issue 09 stores the bytes. This issue gets them to the agent, so the composer of the Mac app can send a file.

## Acceptance check

- The Claude driver gets an image as a block and a PDF as a path line, on the new recording (spec section 9, item 9).
- A change of the copy by the agent leaves the stored file and its hash as they were (spec section 9, item 9).
- A path with a space (`Application Support`) reaches the Read tool as one path.
- An image of 6 MiB goes as a path line, not as a block.
- The text block is the last block of each message with attachments.
- The `session` frame of a Claude thread says `can.attachments` with the five fields.
- After a `thread.delete`, its `files` folder is gone.
- `bun preflight` passes.

## Tests

1. "a change of an attached file by the agent changes the stored file"
2. "an image over the API limit fails the turn" (it must go as a path line)
3. "a slash command with an image does not start its skill" (the text block must stay last)

## Files

New: `runner/attachments/copies.ts`, `chat/server/message.ts` (moved from `platform/runtime/message.ts`, with `ImageBlock` and `MessageAttachments` from `platform/runtime/runner.ts`), a recording in `tests/fixtures/sdk/`. Changed: `runner/drivers/claude/driver.ts`, `runner/drivers/claude/input.ts`, `runner/thread/host.ts`, `chat/protocol/session.ts`, `chat/protocol/schema.ts` (the session frame), `platform/runtime/runner.ts`, and the imports of the message builder and the two types in `platform/`.

## Dependencies

Inside this spec: issue 09 (the store, the limits of a message, and the driver flag for files).

Across specs: none. The composer of the Mac app sends files through the bridge of the desktop shell (desktop shell section 5.3).

## What it does not do

- A PDF as a `document` block. T3 Code sends a small PDF that way (spec section 2). A later change can add it.
- The Codex and ACP drivers: the drivers spec.

## Follow-up

- A copy makes its folder with `mkdir`, and a link that the agent put at `threads/<thread>` makes that folder in the target of the link. The copy itself stops at the check of the real path, so it writes no file there. If the runner ever runs the agent in a sandbox that keeps it from other folders, open the folder chain with `O_NOFOLLOW_ANY` and copy through the handle. (Found in the review of issue 11, PR 573.)
