# A refused systemd install with a linked data path leaves an empty folder

Status: done in PR 879. Found in the review of PR 780. A refusal of the real path now removes the folders that the install made.

Spec: [the runner](../spec.md), section 5.18, the service command.

## What happens

`install()` of the systemd unit checks the data path and the logs path with `unitSafe` (`runner/systemd/unit.ts:259-260`). Then it makes the data folder with mode 0700 (`unit.ts:261`). Only after that does it resolve the real path and check it again (`unit.ts:264`).

The data path can be a link, or hold a link on the way. Then the real path can hold a character that a unit cannot hold. Then `unitSafe` refuses the install at `unit.ts:264`, and the empty 0700 folder that `unit.ts:261` made stays.

## Why

A refused install should change nothing on disk. The owner finds an empty folder that no runner uses.

## What to do

Resolve and check the real path before the `mkdir`. For a folder that does not exist yet, resolve the real path of its nearest parent that exists, and check the full path from there. Or remove the folder when the check after it fails, if `unit.ts:261` made it.

## Acceptance check

- An install whose real data path holds a refused character leaves no new folder.
- An install with a plain path works as today.
- `bun preflight` passes.

## Tests

One runner test in the tests of `runner/systemd/unit.ts`, bug name "a refused install with a linked data path leaves an empty folder".

## Dependencies

[Issue 54](54-install-refusal-names-the-wrong-variable.md) changes the refusal text of `unitSafe`. Either can land first.

<!--
Sources of each fact:
- The order of unitSafe, mkdir and realpath: read, runner/systemd/unit.ts:256-264 on origin/main 78884c641.
- What unitSafe refuses: read, runner/systemd/unit.ts:107-120 on origin/main 78884c641.
-->
