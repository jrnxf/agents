# The name of a shown file can hold a line separator or a bidi control

Status: built in PR 631. A follow-up of issue 20 (PR 582). The runner side of `chat.show` has no gap: its store refuses such a name.

The review of PR 582 found that one path to the attachment store of the host skips the name rule of the upload. Spec: [the runner](../spec.md), section 5.9 (the name rule). Code: `shownName` in `platform/attachments/service.ts`, `upload` in `platform/attachments/store.ts`, `nameBreaksLine` in `chat/server/name.ts`.

Severity: low. The agent names the file, and the UI shows that name as one line of text.

## What

1. The upload route of the host refuses a name for which `nameBreaksLine` is true: a control character, U+2028, U+2029 or a bidi control (`platform/http/routes/attachments.ts`).
2. The `chat.show` tool of an agent stores its file through `show()` in `platform/attachments/service.ts`. Its name comes from the agent, through `shownName`, which replaces only `\p{Cc}`. `store.upload` checks no name. So U+2028 or a bidi control in a name that the agent shows reaches the UI, and can show a second line or turn `txt.exe` into `exe.txt`.
3. Fix: `shownName` replaces each character that `nameBreaksLine` refuses with `_`, with the same pattern. Check the runner side of `chat.show` (PR 573) for the same gap.

## Why

The owner trusts a file name in the chat to be what it says. One rule for each path keeps it so.

## Acceptance check

- A file that the agent shows with U+2028 or U+202E in its name gets `_` in their place.

## Tests

1. "a file that the agent shows cannot put a line separator or a bidi control in its name" (a unit test of `shownName` or of `show()`).

## Dependencies

None.
