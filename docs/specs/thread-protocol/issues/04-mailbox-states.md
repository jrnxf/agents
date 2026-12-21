# The mailbox states

Status: built in PR 428.

The states are defined. A live mailbox still needs the hub to store and deliver commands.

Wave 2. Spec: [thread protocol](../spec.md), sections 5.3 and 5.6.

## What

1. The states of a command in the mailbox: `waiting`, `sent`, `accepted`, `refused`, `taken back`.
2. One pure function that moves a command from state to state on each event: the hub stores it, the hub sends it down the line, a receipt comes, the line drops before a receipt, the sender takes it back.
3. An accepted command leaves the mailbox. A refused one stays with its reason until its sender removes it.
4. A command that the hub has sent cannot be taken back with the mailbox path. The function refuses it.
5. After a drop, each `sent` command with no receipt goes back to `waiting`, in the order in which it came.
6. The order of the commands of one runner is the order in which they came.

## Why

The decision of the owner says: "A message from the phone goes to a mailbox on the hub, and the runner takes it from there." The phone shows these states. The hub build stores them. The rules are pure now, so the hub build only adds the table.

## Acceptance check

- Both `mailboxCommandSchema` and the line command frame use `commandSchema`. A held `pr.*` command that the runner does not support must get a refused receipt with `command_unknown` on this path too.
- A command that waits through a drop is sent again, once, in its place.
- `bun preflight` passes.

## Tests

1. "a command sent before a drop is lost"
2. "a command taken back after the send runs anyway"

## Dependencies

Issue 02 (the command and the receipt).
