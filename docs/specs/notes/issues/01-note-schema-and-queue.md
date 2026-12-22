# The note schema and the queue copy

Status: built in PR 558. `messageFits` and `ENTRY_MAX_BYTES` are in `chat/protocol/session.ts`, and the runner calls `messageFits` only for a draft with notes until thread protocol issue 08 checks every message.

Wave 1. Spec: [notes on any output](../spec.md), sections 5.2, 5.3 to 5.5 (the anchor types), 5.9, rules 1, 3 and 5, decision 6 item 9, the owner's picks 7.1 and 7.2, and "done when" items 2 and 3. Protocol: [thread protocol](../../thread-protocol/spec.md), section 5.2 and rule 7.

## What

1. `noteSchema` and `anchorSchema` in `chat/protocol/schema.ts`. The anchor is a union of `text`, `diff` and `page`, with a loose fallback of `{ kind: string }`, the way the protocol keeps an unknown event.
2. An optional `notes` list on `draftSchema`, `queuedDraftSchema` and `userMessageEventSchema`. `Draft`, `QueuedDraft` and `UserMessageEvent` in `chat/protocol/session.ts` gain `notes?: Note[]`.
3. `chat/protocol/index.ts` exports the new schemas for the app, the runner and a hub.
4. `runner/queue/queue.ts` copies `notes` from the draft into the queued draft and into the `user.message`. Today it copies text, `draftId`, `queuedId` and attachments field by field, so a new field is lost unless it is named there.
5. The runner checks the limits when it takes `message.send`: at most 200 notes, at most 8,000 characters of comment, the copy caps of each kind, and the entry limit for the whole message: `messageFits` of protocol issue 08 (thread protocol section 5.15). A failed check refuses the command with a reason.
6. The protocol spec lists the shape of a note in its section 5.2, in the same pull request. The protocol spec already names a `notes` field there and leaves its shape to the notes spec. So this is an addition (protocol rule 7). This issue changes the protocol spec in the same pull request.

## Why

A `user.message` is an entry of the log, and an entry never changes. So the shape of a note stays in each log for good (spec section 1). Typed fields, checked by the schema, are the owner's pick 7.1. Each kind keeps a copy of its target, so a note never needs its target to be read (the owner's pick 7.2).

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**A note never needs its target to be read.** The anchor holds a copy. The agent, the bubble and a hub copy read the note with no other entry and no file."
- "**The shape only grows.** A new anchor kind or a new field is optional (thread protocol, rule 7). A reader keeps an anchor of a kind that it does not know, and shows the note with its text and copy."
- "**One send, one message.** The notes of a send go in the `user.message` of that send. There is no other event for a note."

Checks:

- A test sends a message with one note of each kind, kills the runner, and reads the same notes back from the log after the restart. ("Done when" item 2.)
- A test parses a log with an anchor kind of `"shape"`, and the note keeps its text and its unknown anchor. ("Done when" item 3, its parse half. Issue 08 builds the bubble half.)
- A draft of 201 notes is refused by the runner with a reason.
- `message.send` and `thread.create` do not change: they carry the notes inside the draft.
- `bun preflight` passes.

## Tests

1. "the queue drops the notes of a draft"
2. "a note with an unknown anchor kind fails to parse"
3. "the runner takes a draft over the note limits"

## Files

Changed: `chat/protocol/schema.ts`, `chat/protocol/session.ts`, `chat/protocol/index.ts`, `runner/queue/queue.ts`, `runner/thread/host.ts` (the limit check at `message.send`), `docs/specs/thread-protocol/spec.md` (section 5.2).

The thread tools build changes `runner/thread/host.ts` too. Merge the base before review.

## Dependencies

None.
