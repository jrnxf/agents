# Steps in the pane

Status: planned.

Wave 3. Spec: [the settings dialog](../spec.md), section 5.3, pick 4.

## What

1. Pair a machine, Add over SSH and Add a repository open in the pane as a detail, with the crumb, in place of a dialog over the dialog.
2. A confirm (remove a machine, remove the runner, leave the hub) stays an alert dialog over the settings dialog.

## Why

A dialog over a dialog is a layer on a layer: two backdrops, two focus traps and two Esc handlers (decision 0022). A step in the pane has one.

## Acceptance check

- Each step works as before, and its back crumb returns to its section.
- Esc in an alert closes the alert only.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

None new. The SSH machine and new folder browser tests follow the step into the pane.

## Dependencies

Issue 02.
