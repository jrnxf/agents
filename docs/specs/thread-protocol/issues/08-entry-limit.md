# The size limit of an entry

Status: built in PR 569.

Wave 5. Spec: [thread protocol](../spec.md), sections 5.1 and 5.15, and the owner's picks of 2026-12-21, second round (protocol question 7.4). Runner: [the runner](../../runner/spec.md), section 5.9.

## What

1. The protocol additions, in `chat/protocol/`:
   - `ENTRY_MAX_BYTES = 65_536`, and `eventBytes(event)`: the size of the JSON of one event in UTF-8.
   - The schema of a cut, `{ path, bytes, file }`, in `chat/protocol/schema.ts`. `path` is a list of keys and indexes. `bytes` is a whole number. `file` is the id of the whole string, or null. Each event may carry `cut`, a list of cuts. The event schemas are loose objects, so a reader of today keeps the field and ignores it (rule 7). `cutsOf(event)` reads the list, and an invalid list reads as none.
   - The refusal code `message_too_large` in `REFUSAL` of `chat/protocol/commands.ts`.
   - `messageFits(draft)`: whether the `user.message` of a draft fits the limit. It counts the text, the notes and the attachment references, plus a margin of 1 KiB for the fields that the runner adds. The runner and the app both call it, so they never disagree.
2. The cut, as a pure function in `runner/thread/cut.ts`. It takes an event and gives the event that fits, with `cut`, and the whole string of each cut:
   - Cut the longest string first, then the next one, until the event fits. Cut at most 64 strings of one event (spec section 5.15). Each cut writes a file before the entry, so the cap bounds the file writes of one event. In practice three strings of an event get long.
   - Keep the start and the end of a string, 6 parts to 1, with one line between them: `[… 412 KB cut …]`. The first cut keeps at most 48 KiB and 8 KiB, and at most the room that the other strings leave when they stay whole. Only when that room is under 1 KiB plus the cut line does it leave about 1 KiB to each later string that it can cut. A later cut keeps the room that is left, and at least 1 KiB. Each cut leaves room for the longest cut line that it can get: a smaller cut can have a longer label (`690 B` against `2 KB`).
   - Never cut a string under 1 KiB. Never split a character: a cut falls between two code points. Skip a cut whose cut string and cut entry are not smaller than the whole string, because it would make the event larger.
   - An event that still does not fit after each longer string is cut goes on with the cuts that it got, and the file of each cut.
   - The cut walks the event with a stack of its own, so a deep event cannot overflow the call stack. It makes the path only of the strings that it picks. Only `JSON.stringify` makes the cut fail (a BigInt, a cycle). Then the host logs the error and appends the event whole, as an event that does not fit, when the store can write it.
   - An event that the store cannot write is dropped (spec section 5.15): one that nests more than 1,000 levels (`MAX_DEPTH`), or one that JSON cannot write. The real ceiling is `JSON.stringify` of Bun, at about 40,000 levels, and 1,000 is the margin. The host checks the depth before the cut, with a walk of its own that stops at the first level over. A fixed bound does not hang on the stack that is left where the store writes the entry. The host logs the event, and the rest of the batch goes on.
   - A result is never dropped: a small error result stands in for it (`standInResult`), so the turn ends. It keeps the reasons, the text and the spend, so a stopped turn still shows as stopped, and the host cuts it as any result.
   - An approval or a question is refused with `AskRefused`, and the owner never sees it. The Claude driver gives the agent a deny with the reason. The Codex driver answers `decline`, not `cancel`, and adds a line for the owner, so the turn goes on. The ACP driver picks only a `reject_once` option, never `reject_always`, which would deny the next calls of the tool too. When the agent gives no `reject_once`, it answers `cancelled`, which ends the turn. In both cases it adds a line for the owner.
3. The thread host (`runner/thread/host.ts`) runs the cut on each event of the driver sink before `append`. For each cut, it writes the whole string with `put` of the attachment store (runner issue 09), as a text file named for the event type and the path, such as `tool.result-output.txt`. Then it fills `file` with the id. A string over the file limit of 50 MiB gets `file: null`. So does a string whose write fails (a full disk, for example): the runner logs the error, and the entry keeps its cut. The same cut runs on the result at the end of a turn, on an approval and on a question, as they can hold the whole input of a tool.
4. The thread host holds each such file for its thread (`hold(thread, id)` of runner issue 09), in the same transaction as the entry. So the sweep never removes it, and a `thread.delete` releases it. The file is written before its entry. A crash between the two leaves a file that no row holds, and the sweep removes it after 24h.
5. The limit of a command. At `message.send` and `thread.create`, the runner (`runner/core/core.ts`) refuses a draft that `messageFits` refuses, with `message_too_large`. The log gets no entry of it. The words of the owner are never cut.
6. Fixtures in `tests/fixtures/protocol/`: an event with `cut`, and one with a cut whose `file` is null. The fixture test of issue 06 runs them (spec section 5.24, item 8).

## Why

The owner picked 64 KiB, with the whole value in a file (spec section 6, protocol question 7.4). With no image, the largest real item is 144 KB, and about 0.02% of real items are over 64 KiB. One item with an image is 1.49 MB, larger than a batch of the line (spec section 5.12). With the limit, a batch of 1 MB holds at least 15 entries. A tail read on the phone stays small, and nothing is lost: the whole value is a file. OpenCode and Claude Code do the same with a long tool output.

## Acceptance check

- A runner test appends a `tool.result` of 300 KiB. The event is at most 64 KiB, holds `cut`, and the file holds the whole output (spec section 5.24, item 3).
- An event with two strings of 60 KiB fits after one cut: the first cut keeps the room that the second leaves whole.
- A cut of a string of emoji at the limit leaves no half character. The JSON of the entry parses, and each string is valid UTF-16 with no lone surrogate.
- The sweep after 24h keeps the file of a cut entry. A `thread.delete` releases it, and the next sweep removes it.
- A `message.send` whose text is 70 KiB is refused with `message_too_large`, and the log holds no entry of it.
- A reader of today reads a fixture with `cut` and shows the text with the cut line.
- `bun preflight` passes.

## Tests

1. "a long tool output loses its middle for good" (the whole value is in the file)
2. "an event with two long strings stays over the limit"
3. "a cut splits a character in two"
4. "the sweep removes the file of a cut entry"
5. "a long message of the owner is cut"
6. "an event that still does not fit keeps its cut"
7. "a failed write of the file loses the event"
8. "a long approval, question and result are cut" (each file stays after the sweep)
9. "a deep event is dropped, a deep ask is refused, and the turn ends" (an input 39,998 levels deep: JSON can write the event, but not the entry around it)
10. "a refused Codex approval stops the turn" (in `runner/drivers/codex/driver.test.ts`)

## Files

New: `runner/thread/cut.ts`, `runner/thread/cut.test.ts`. Changed: `chat/protocol/schema.ts`, `chat/protocol/events.ts`, `chat/protocol/commands.ts`, `chat/protocol/index.ts`, `runner/thread/host.ts`, `runner/core/core.ts`, `runner/queue/types.ts`, the Claude, Codex and ACP drivers, and the fixtures in `tests/fixtures/protocol/`.

## Dependencies

Inside this spec: none. [Issue 15](15-cut-on-screen.md) builds the screens of the limit on top of this issue.

Across specs:

- Runner issue 09, the attachment store: `put`, `hold` and the sweep. This issue starts when it lands.
- The notes spec. Its cap of the notes of one message follows this limit (its section 5.2 and decision 10). `messageFits` counts the notes, so notes issue 01 calls it in place of its own cap of 512 KB.

## What it does not do

- The screens: "Show the whole output" and "Send as a file" are issue 15. So is an error that the owner sees when the file of a cut was not stored: this issue logs it on the runner only.
- A limit on a delta. The entry at its end is cut.
- A refusal of a larger entry by the schema. A copy holds the log as it is (rule 4).
- A cut of the entries that a runner of today wrote. Only new entries are cut.
