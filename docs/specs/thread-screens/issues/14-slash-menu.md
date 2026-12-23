# The slash menu

Status: built. The host sends the list only when it changes.

Spec: [the screens of a thread](../spec.md), section 5.6. The list travels in the `session` frame: [thread protocol](../../thread-protocol/spec.md) section 5.3. The owner picked one menu for the commands and the skills, a cache for each folder, and `/clear` only if a measure shows that it works.

## What

1. The Claude driver gives the commands of Claude Code: the rows from `initializationResult()` and each `commands_changed` message, the tags from the `init` message. The commands of the terminal stay out.
2. The ACP driver gives the commands from `available_commands_update`.
3. The thread host sends the last list in the `session` frame. The core keeps the last list of each provider and folder for a new thread. Nothing goes to the store.
4. The composer opens a menu on a `/` at the start of the draft. A pick puts `/name ` in the field. A row with an unknown source shows as "user".

## Why

Claude Code and the other agents take a command or a skill as `/name` at the start of a message. The owner had to know each name by heart.

## The /clear measure

`/clear` came through a real runner and a real Claude thread. Claude Code sent `conversation_reset`, then an `init` message with a new session id. The driver row saved that new id, and the next turn ran on the new session: the model did not know a word from before the clear. So `clear` stays in the menu.

## Acceptance check

- A `/` at the start of the draft lists the commands of the agent. A `/` later in the text opens no menu.
- A command of the terminal does not show.
- A new thread in a folder shows the last list of that folder before its driver gives one.
- A second list replaces the first.
- `bun preflight` passes.

## Tests

1. "the menu hides the commands of the terminal and tags each source" (the Claude mapping)
2. "a list goes out once both parts came, and a new list replaces it" (the Claude mapping)
3. "the commands of the driver reach the state, and a new thread in the place starts with them" (the runner core)
4. "the slash menu opens only for a slash at the start of the draft" (the query of the menu)
5. "the commands of an ACP agent reach the sink, and an empty list clears them" (the ACP driver)
6. "a huge list of an ACP agent is cut before it reaches the state" (the runner core)

## Dependencies

Issue 02. The skills of Codex come in a later issue.
