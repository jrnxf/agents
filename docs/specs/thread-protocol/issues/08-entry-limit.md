# The size limit of an entry

Status: not built.

Wave 5. Spec: [thread protocol](../spec.md), sections 5.1 and 5.15, and the owner's picks of 2026-12-21, second round (question 7.4). Runner: [the runner](../../runner/spec.md), section 5.9.

## What

1. The protocol additions, in `chat/protocol/`:
   - `ENTRY_MAX_BYTES = 65_536`, and `eventBytes(event)`: the size of the JSON of one event in UTF-8.
   - The schema of a cut, `{ path, bytes, file }`, in `chat/protocol/schema.ts`. `path` is a list of keys and indexes. `bytes` is a whole number. `file` is the id of the whole string, or null. Each event may carry `cut`, a list of cuts. The event schemas are loose objects, so a reader of today keeps the field and ignores it (rule 7). `cutsOf(event)` reads the list, and an invalid list reads as none.
   - The refusal code `message_too_large` in `REFUSAL` of `chat/protocol/commands.ts`.
   - `messageFits(draft)`: whether the `user.message` of a draft fits the limit. It counts the text, the notes and the attachment references, plus a margin of 1 KiB for the fields that the runner adds. The runner and the app both call it, so they never disagree.
2. The cut, as a pure function in `runner/thread/cut.ts`. It takes an event and gives the event that fits, with `cut`, and the whole string of each cut:
   - Cut the longest string first, then the next one, until the event fits.
   - Keep the start and the end of a string, 6 parts to 1, with one line between them: `[… 412 KB cut …]`. The first cut keeps at most 48 KiB and 8 KiB. A later cut keeps the room that is left, and at least 1 KiB.
   - Never cut a string under 1 KiB. Never split a character: a cut falls between two code points.
   - An event that still does not fit after each longer string is cut goes on as it is.
3. The thread host (`runner/thread/host.ts`) runs the cut on each event of the driver sink before `append`. For each cut, it writes the whole string with `put` of the attachment store (runner issue 09), as a text file named for the event type and the path, such as `tool.result-output.txt`. Then it fills `file` with the id. A string over the file limit of 50 MiB gets `file: null`.
4. The thread host holds each such file for its thread (`hold(thread, id)` of runner issue 09), in the same transaction as the entry. So the sweep never removes it, and a `thread.delete` releases it. The file is written before its entry. A crash between the two leaves a file that no row holds, and the sweep removes it after 24h.
5. The limit of a command. At `message.send` and `thread.create`, the runner (`runner/core/core.ts`) refuses a draft that `messageFits` refuses, with `message_too_large`. The log gets no entry of it. The words of the owner are never cut.
6. The screens:
   - A tool output, a tool input or the text of a step with a cut shows "Show the whole output". It reads the file with `GET /v1/attachments/:id` from the source of the thread and shows the whole text in place of the cut text. The parts are `web/src/components/chat/chat-tool.tsx`, `call-detail.tsx`, `terminal-block.tsx` and `agent-message.tsx`. `chat/client/steps.ts` gives each step its cuts.
   - A cut with `file: null` shows the cut text and no action.
   - The composer checks `messageFits` before it sends (`chat/client/composer.ts`, `web/src/components/thread/thread-composer.tsx`). Over the limit, it offers "Send as a file": the text goes up as a file (`POST /v1/attachments`) and the message holds a reference to it.
7. Fixtures in `tests/fixtures/protocol/`: an event with `cut`, and one with a cut whose `file` is null. The fixture test of issue 06 runs them (spec section 5.24, item 8).

## Why

The owner picked 64 KiB, with the whole value in a file (spec section 6, question 7.4). With no image, 37 of 202,588 real items are over 64 KiB, and the largest is 144 KB. One item with an image is 1.49 MB, larger than a batch of the line (spec section 5.12). With the limit, a batch of 1 MB holds at least 15 entries. A tail read on the phone stays small, and nothing is lost: the whole value is a file. OpenCode and Claude Code do the same with a long tool output.

## Acceptance check

- A runner test appends a `tool.result` of 300 KiB. The entry is at most 64 KiB, holds `cut`, and the file holds the whole output (spec section 5.24, item 3).
- An event with two strings of 60 KiB fits after two cuts.
- A cut of a string of emoji at the limit leaves no half character. The JSON of the entry parses, and each string is valid UTF-16 with no lone surrogate.
- The sweep after 24h keeps the file of a cut entry. A `thread.delete` releases it, and the next sweep removes it.
- A `message.send` whose text is 70 KiB is refused with `message_too_large`, and the log holds no entry of it.
- A reader of today reads a fixture with `cut` and shows the text with the cut line.
- "Show the whole output" shows the whole text of the 300 KiB output.
- `bun preflight` passes.

## Tests

1. "a long tool output loses its middle for good" (the whole value is in the file)
2. "an event with two long strings stays over the limit"
3. "a cut splits a character in two"
4. "the sweep removes the file of a cut entry"
5. "a long message of the owner is cut"

## Files

New: `runner/thread/cut.ts`. Changed: `chat/protocol/schema.ts`, `chat/protocol/events.ts`, `chat/protocol/commands.ts`, `runner/thread/host.ts`, `chat/client/steps.ts`, `chat/client/composer.ts`, `web/src/components/chat/chat-tool.tsx`, `web/src/components/chat/call-detail.tsx`, `web/src/components/chat/terminal-block.tsx`, `web/src/components/chat/agent-message.tsx`, `web/src/components/thread/thread-composer.tsx`, and the fixtures in `tests/fixtures/protocol/`.

## Dependencies

Inside this spec: none.

Across specs:

- Runner issue 09, the attachment store: `put`, `hold` and the sweep, and `GET /v1/attachments/:id` for the screen. This issue starts when it lands.
- The notes spec. Its cap of the notes of one message follows this limit (its section 5.2 and decision 10). `messageFits` counts the notes, so notes issue 01 calls it in place of its own cap of 512 KB.
- Hub copy issue 10. The line sends the file of each cut to the hub as it sends the files of a message (spec section 5.23). Until then, "Show the whole output" works only from the runner.

## What it does not do

- A limit on a delta. The entry at its end is cut.
- A refusal of a larger entry by the schema. A copy holds the log as it is (rule 4).
- A cut of the entries that a runner of today wrote. Only new entries are cut.
