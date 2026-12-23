# Images across a whole Claude thread

Status: closed for now (option A), measured 2026-12-23

A follow-up of issue 10. The review of the Claude attachments pull request (PR 560) found that its limits hold for one message only. Spec: [the runner](../spec.md), section 5.9. Code: `imageBlockLimits` in `runner/drivers/claude/input.ts` (PR 560, not on main yet), and `chatImages` in `platform/attachments/limits.ts`.

## Why

The runner of PR 560 sends an image as a base64 block when it fits. It limits one message to 20 blocks and 16 MiB. A Claude thread is one session, so the images of earlier turns stay in the history that the next request sends. They add up. A long session with a few screenshots a turn grows past any limit of one message, and each new turn sends all of them again.

The host already limits the whole chat: `chatImages: 10` and `chatImageBytes: 16 MiB` in `platform/attachments/limits.ts` (checked in `platform/attachments/service.ts`, line 196). The runner has no such limit.

## What the Claude API says

From the Claude API docs, "Vision" (`platform.claude.com/docs/en/build-with-claude/vision`, read on 2026-12-22) and "API overview" (request size limits):

- At most 100 images in one request for a model with a 200k-token context window, and 600 for the other models.
- Each side of an image is at most 8,000 px. Over 20 images in one request, each side is at most 3,000 px. The count includes images of earlier turns that the request sends again, and images inside `tool_result` content.
- One image is at most 10 MB (base64) on the first-party API, and 5 MB on Amazon Bedrock.
- One Messages request is at most 128 MB on the first-party API since 2026-10-28 (release notes). Bedrock allows 20 MB. Claude Models on Google Cloud (Google managed) allows 30 MB. The other partner platforms allow 32 MB.
- Past 20 images, a request with a side over the limit fails with `invalid_request_error`. A request over the size limit fails with 413 `request_too_large`.

So a long thread can fail in two ways: the request is too large, or it holds over 20 images with one image over 3,000 px. A failure repeats on each later turn, because the history stays.

If PR 560 still holds the stale figures (2,000 px and 32 MB) when this work starts, fix them here.

## Open question for the owner

What should the runner do when the images of a session pass a limit?

1. Count the images that the session holds in its history, per thread. The runner knows them: each `user.message` of the thread names its attachments.
2. When a new message would pass the limit, send the older images as path lines (`Attached: <name> at "<path>"`) and keep the newest as blocks. The copies stay on disk (issue 10, item 1), so the agent can still read an old image with `Read`.

Options:

- A. Do nothing. A long session fails at the API limit with a plain error. Simple, and the failure repeats on every later turn.
- B. Refuse the new image with a named refusal, as the host does at 10 images. The owner sees why and starts a new thread.
- C. Keep the newest images as blocks up to a budget, and let the older ones fall back to path lines. The session never fails, and the agent can still read an old image.

Recommendation: C, with a budget of 20 image blocks in the history and 16 MiB of image bytes, the same numbers as one message today. Reasons from the docs: 20 is the count at which the stricter 3,000 px rule starts, so the runner never needs to resize an image. 16 MiB is about 21.3 MiB of base64, far under the 128 MB of the first-party API, and under the 30 MB and 32 MB of the other partner platforms. It is over the 20 MB of Bedrock. No data here says which platform a runner reaches. If a runner must serve Bedrock, the byte budget must drop to about 12 MiB (16 MB of base64). No data exists on how often a real thread passes 20 images, so measure it first: count the images per thread in the store of the runner (`attachment_refs`) before the work starts. If no thread passes 10 images, take option A and close this issue.

A limit of the session must not change the history that the SDK holds. The runner can only choose how it builds the next message. So the budget works on new messages: the images that the history already holds stay, and the next message sends its images as path lines when the budget is gone. That makes the budget a cap on growth, not a trim of the past. If the owner wants a trim of the past, that needs a compaction step, and it is a larger issue.

## Measured

The owner picked "measure first". On 2026-12-23, two aggregate queries read the store of the owner's runner. The store was open read-only with no lock (SQLite `mode=ro&immutable=1`), because the running runner holds an exclusive lock. Each query printed only counts, as lines of `images|threads`:

- Query A, a lower bound: the image refs of each thread in `attachment_refs` (one row per thread and file, hub refs left out). It printed `0|7`.
- Query B, the exact count: the image attachments that the `user.message` entries of each thread name. It printed `0|7`.

So the store holds 7 threads, and none of them has an image. The open with no lock reads only the main file of the database: writes since the last checkpoint of its WAL may not show. 7 threads is a small sample, so this shows no current need for C, not that heavy use stays under 10 images.

Open it again when a real thread passes 10 images, or when the app gets daily use.

## What (after the owner decides, for option C)

1. The thread host keeps, for each Claude thread, the count and the bytes of the image blocks that its turns sent.
2. `userContent` takes that count as input. An image that fits a block and fits the budget goes as a block. Each other image goes as a path line.
3. The count survives a restart of the runner: derive it from the `user.message` entries of the thread, never from memory.
4. The capability `attachments` names the budget, as it names the limits of one message.

## Acceptance check

- A thread with a budget of N blocks sends the first N images as blocks, and the next images as path lines.
- The budget is the same after a restart of the runner.
- `bun preflight` passes.

## Tests

1. "images past the budget of a thread go as path lines, and the budget survives a restart"

## Dependencies

Issue 10 (PR 560 holds its work). The owner's answer to the open question.
