# The new thread

Status: built in PR 471. Issue 12 moves the trust marks from the app to the runner.

The app still sends a mode. The runner has no repository list, trust marks or effort option.

Wave 4. Spec: [the screens of a thread](../spec.md), section 5.13.

## What

1. The new thread page in the main area: "New thread" in the top bar, the prompt "What should the agent do?", and the composer with two chips under the field. The field has the placeholder "Describe the task".
2. The repository chip: a menu with a search, keyed by the folder. Until a runner lists its repositories and folders (section 5.14), the menu lists each `folder` of the places of the summaries of `GET /v1/threads`, once. Issue 05 adds that path to the fake source. Each item takes the repository label function of issue 01: the `repository` of the place of the newest thread in that folder, else the last part of the folder path. The last used folder comes first: the folder of the thread with the newest last entry in the list. A pick fills the `folder` of the place of `thread.create`, and its `repository` when that place has one, and sends no `branch`. The fake source fills the same list in tests.
3. "Choose a folder": the last item of the menu. It opens the native folder dialog through the desktop shell, and the pick fills the `folder` of the place of `thread.create`, with no `repository` and no `branch`. The new thread then adds its folder to the menu (item 2). A runner with no thread yet lists no folder, so the menu holds only this item. The preload call `chooseFolder()` of desktop shell issue 01 opens it. Tests read it through a port with a fake.
4. The place chip: "This Mac" or "Host". The default comes from the repository setting "New threads run on", else from "Where a new thread runs". Both are settings of the desktop shell (its section 5.14, issue 10). "Host" shows only when a host runner speaks the protocol (decision 0014, item 4).
5. The mode pick and the model pick, with the lists of issue 02. No thread exists yet, so no `session` frame lists the choices. Until the gap of section 5.14 closes, read the fixed list of issue 02 in `chat/client/`: the Claude provider, its models, its modes and its default mode. The provider of the thread is the provider of the picked model.
6. The mode default is the setting of the repository. With none, it is the default mode of the provider. `thread.create` requires a mode, so it always names one.
7. No effort pick: `thread.create` has no effort field. The thread starts at the default effort of the driver. The effort pick waits on the gap of the effort option (section 5.14).
8. Send: `thread.create` with a thread id that the app makes, the runner, the place, the provider, the model, the mode and the first message. Then the app opens the new thread with the message as pending. `thread.create` has no title, so the new thread shows the first line of its first message as its title, through the title function of issue 01.
9. The trust step: the dialog "Trust this folder?" before the first thread in a folder that the owner has not trusted, with "Trust and start" and "Cancel". A folder inside a trusted folder is trusted. "Cancel" keeps the draft. Keep the trust marks in a view model with a store that the app gives. The runner keeps no mark yet (section 5.14).

## Why

The new thread is where each thread starts. The trust step closes the gap that the runner spec names: an SDK session shows no trust dialog, so the hooks of a repository run on the first turn.

## Acceptance check

- The repository chip lists each folder of the threads of the fake source once, the last used first, and "Choose a folder" last. An item shows the repository of its place, else the last part of its folder path.
- After a thread that "Choose a folder" started, the menu lists its folder.
- With no thread in the fake source, the menu holds only "Choose a folder". A pick from the fake dialog sends `thread.create` with that `folder`.
- A new thread with no title shows the first line of its first message.
- A send in a trusted folder sends `thread.create` with the repository, the place, the provider, the model and a mode. With no mode set for the repository, the mode is the default mode of the provider.
- A send in a folder that is not trusted shows the dialog first. "Cancel" keeps the draft and sends nothing.
- A folder inside a trusted folder shows no dialog.
- `bun preflight` passes.

## Tests

1. "a thread starts in a folder the owner never trusted" (a unit test of the trust check, with a parent folder)
2. "a new thread with no repository mode sends no mode" (a unit test of the `thread.create` draft: it names the default mode of the provider, because the runner refuses a command with no mode)

## Dependencies

Issues 02 and 05. Issue 05 adds `GET /v1/threads` to the fake source, and the repository chip reads it. Issue 10 of the desktop shell, for the settings "Where a new thread runs", "New threads run on" and the default mode of a repository. Until it lands, read them through the same port with a fake. Desktop shell issue 01, for the preload call `chooseFolder()` of "Choose a folder". It lands in the first wave of that spec.
