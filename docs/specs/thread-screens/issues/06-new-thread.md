# The new thread

Wave 3. Spec: [the screens of a thread](../spec.md), section 5.13.

## What

1. The new thread page in the main area: "New thread" in the top bar, the prompt "What should the agent do?", and the composer with two chips under the field.
2. The repository chip: a menu with a search, the last used repository first. Until a runner lists its repositories (section 5.14), the menu lists the repositories of the threads that the runner already lists, from the place of each summary of `GET /v1/threads`. A pick fills the `repository` and the `folder` of the place of `thread.create`, from the newest thread in that repository, and sends no `branch`. A runner with no thread yet lists no repository. The fake source fills the same list in tests.
3. The place chip: "This Mac" or "Host". The default comes from the repository setting "New threads run on", else from "Where a new thread runs". Both are settings of the desktop shell (its section 5.14, issue 10). "Host" shows only when a host runner speaks the protocol (decision 0014, item 4).
4. The mode pick and the model pick, with the lists of issue 02. No thread exists yet, so no `session` frame lists the choices. Until the gap of section 5.14 closes, read the fixed list of issue 02 in `chat/client/`: the Claude provider, its models, its modes and its default mode. The provider of the thread is the provider of the picked model.
5. The mode default is the setting of the repository. With none, it is the default mode of the provider. `thread.create` requires a mode, so it always names one.
6. No effort pick: `thread.create` has no effort field. The thread starts at the default effort of the driver. The effort pick waits on the gap of the effort option (section 5.14).
7. Send: `thread.create` with a thread id that the app makes, the runner, the place, the provider, the model, the mode and the first message. Then the app opens the new thread with the message as pending.
8. The trust step: the dialog "Trust this folder?" before the first thread in a folder that the owner has not trusted, with "Trust and start" and "Cancel". A folder inside a trusted folder is trusted. "Cancel" keeps the draft. Keep the trust marks in a view model with a store that the app gives. The runner keeps no mark yet (section 5.14).

## Why

The new thread is where each thread starts. The trust step closes the gap that the runner spec names: an SDK session shows no trust dialog, so the hooks of a repository run on the first turn.

## Acceptance check

- The repository chip lists each repository of the threads of the fake source once, the last used first.
- A send in a trusted folder sends `thread.create` with the repository, the place, the provider, the model and a mode. With no mode set for the repository, the mode is the default mode of the provider.
- A send in a folder that is not trusted shows the dialog first. "Cancel" keeps the draft and sends nothing.
- A folder inside a trusted folder shows no dialog.
- `bun preflight` passes.

## Tests

1. "a thread starts in a folder the owner never trusted" (a unit test of the trust check, with a parent folder)
2. "a new thread with no repository mode sends no mode" (a unit test of the `thread.create` draft: it names the default mode of the provider, because the runner refuses a command with no mode)

## Dependencies

Issue 02. Issue 10 of the desktop shell, for the settings "Where a new thread runs", "New threads run on" and the default mode of a repository. Until it lands, read them through the same port with a fake.
