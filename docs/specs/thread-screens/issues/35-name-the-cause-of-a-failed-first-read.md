# Name the cause of a failed first read of the changes

Status: waits for the owner's decision. Split from issue 20, step 5.

Spec: [the screens of a thread](../spec.md), section 5.7. The field is in [the thread protocol](../../thread-protocol/spec.md), section 5.3.

## What happens

A first read of the changes that fails keeps `"reading"`. After 15s the panel shows "Couldn’t read changes yet. Retrying…" (`PendingChanges`, `web/src/components/thread/thread-panel.tsx`). A refusal that does not clear, such as a filter driver name that is not UTF-8 (PR 859), keeps "Retrying" for good, and the text does not say why.

Issue 20 marks a failed read after a good one (`readFailed`). It leaves the first read as it was, because a cause in the `"reading"` form is a `chat/protocol` change that needs the owner's word.

## The decision

Should the `"reading"` form carry the cause of the last failed read, so the panel names it in place of "Retrying"?

- Yes: the runner sends a form such as `{ reading: true, error: "<sentence>" }`, and the panel shows the sentence. Each sentence must be true. The PR 859 text says "A filter driver name in the git config of this folder is not UTF-8.", but the global, system and included config fire it too, so "of this folder" is not exact (read, not measured).
- No: the panel keeps "Retrying", and the owner finds the cause in a terminal.

## Acceptance check

- With a yes: a first read that fails with a known cause names it in place of "Retrying", and the next good read shows the list.
- `bun preflight` passes.

## Dependencies

Issue 20.
