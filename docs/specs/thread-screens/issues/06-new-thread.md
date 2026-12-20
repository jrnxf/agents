# The new thread

Wave 3. Spec: [the screens of a thread](../spec.md), section 5.13.

## What

1. The new thread page in the main area: "New thread" in the top bar, the prompt "What should the agent do?", and the composer with two chips under the field.
2. The repository chip: a menu with a search, the last used repository first. Until a runner lists its repositories (section 5.14), it reads the list from a view model that the fake source fills.
3. The place chip: "This Mac" or "Host". The default comes from the repository setting of the shell spec, else from "Where a new thread runs".
4. The mode pick and the model pick of issue 02. The mode default is the setting of the repository. With none, the pick shows the provider default and `thread.create` sends no mode.
5. Send: `thread.create` with a thread id that the app makes, then the app opens the new thread with the message as pending.
6. The trust step: the dialog "Trust this folder?" before the first thread in a folder that is not trusted, with "Trust and start" and "Cancel". A folder inside a trusted folder is trusted. "Cancel" keeps the draft. Keep the trust marks in a view model with a store that the app gives. The runner keeps no mark yet (section 5.14).

## Why

The new thread is where each thread starts. The trust step closes the gap that the runner spec names: an SDK session shows no trust dialog, so the hooks of a repository run on the first turn.

## Acceptance check

- A send in a trusted folder sends `thread.create` with the repository, the place and the model, and with no mode when the repository sets none.
- A send in a folder that is not trusted shows the dialog first. "Cancel" keeps the draft and sends nothing.
- A folder inside a trusted folder shows no dialog.
- `bun preflight` passes.

## Tests

1. "a thread starts in a folder the owner never trusted" (a unit test of the trust check, with a parent folder)
2. "a new thread sends a mode the owner never picked" (a unit test of the `thread.create` draft)

## Dependencies

Issue 02.
