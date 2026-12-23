# Cap the total size of the queue

Status: not built.

Follow-up of [issue 08](08-entry-limit.md) (the entry limit) and [issue 18](18-commands-only-on-change.md) (the commands only on change).

`queued` in the state has a size limit for each message, but no limit on how many messages wait. Each message must fit the entry limit of 64 KiB (`ENTRY_MAX_BYTES`, `chat/protocol/session.ts:185`), which `refuseLargeMessage` checks (`runner/core/core.ts:274`, called at `:760`). The owner fills the queue, and so do the notices of other threads (`from` at `session.ts:356`, sent by `runner/tools/thread.ts:49`, `runner/tools/pr.ts:477` and `runner/core/children.ts:149`). The runner sends the whole queue in each state. 64 waiting messages of 64 KiB are 4,194,304 bytes, the frame limit of the hub (`platform/hub/line.ts:65`). So about 64 such messages close the hub line with 1009, and the line opens and closes again without end, as a 5 MB model list did before the model and mode caps. It is not reproduced.

Fix: a cap on the total bytes of `queued`, as JSON UTF-8. A `message.send` that would pass it gets a refused receipt, as the entry limit does. The runner never cuts the words of the owner. A notice from another thread gets a tool error that the sending thread sees. No data exists for real queue sizes, so measure some before you pick the cap. A test: "a full queue does not close the hub line", with 70 messages of 64 KiB.
