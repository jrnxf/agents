# The protocol additions of the hub copy

Status: not built.

Wave 1. Spec: [the hub copy and the mailbox](../spec.md), sections 5.2 (the close codes), 5.4, 5.12 and 5.13, and the owner's pick 6.1.4. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.10 and 5.11, rule 7.

## What

This issue builds the five items of spec section 5.13 in `chat/protocol`. Each one is an optional field or a new frame.

1. `hello.versions: { min, max }`, in `chat/protocol/line.ts`. A runner with no field speaks only `version`. A pure function picks the highest version that both sides speak, or none.
2. `owner.name` on the state and the summary of the hub.
3. A `machine` frame, runner to hub: `{ turns, cpu, memory: { used, total }, disk: { free } }`.
4. A new kind of `from`: `{ kind: "device", device, name, client }`, on a command and on `user.message`. It joins `MessageFrom` in `chat/protocol/session.ts` and `messageFromSchema` in `chat/protocol/schema.ts`.
5. The close codes of spec section 5.2 (4400, 4401, 4403, 4409, 4426) as named constants, and the codes `runner_removed` and `file_pending` in the code list of `chat/protocol/commands.ts`.

## The protocol second round

The wire is frozen, and a change to `chat/protocol` goes through the protocol spec (decision 0014, item 5). The five items above are the requests of the hub copy for the protocol second round: the next revision of the protocol spec. This issue does not start until that revision has merged and lists the five items. Then the issue builds them as the revision states them.

If the revision changes a name or a shape, the revision wins. Update this file and the hub copy spec in the same pull request.

## Why

Two sides of different ages meet on the line, so each side needs to say which versions it speaks (spec section 5.4). Each device shows "From your phone", the Mac too, so the device must travel with the command and stay on the event (spec section 6.1.4). The phone and Machines read the name of the Mac and its numbers from the hub (spec section 5.12).

## Acceptance check

- An old reader skips each new field and each new frame (protocol rule 7). A test parses a `hello` with `versions`, a `machine` frame and a `from` of kind device with the reader of today, and none fails.
- The version pick: a runner of version 1 on a hub that speaks 1 and 2 gets 1. A runner that speaks only 3 gets none.
- `MessageFrom` today means "Who sent a message that is not the owner's words." A `from` of kind device is the owner's words. The comment and `isThreadFrom` and `isWatchFrom` stay. A new `isDeviceFrom` lets a screen show a device message as the owner's message, with "From your phone".
- An old reader shows a `from` of kind device as a plain notice (`OtherFrom`). That is the accepted cost of rule 7.
- `bun preflight` passes.

## Tests

1. "a runner that speaks only 3 gets a version from a hub that speaks 1 and 2"
2. "a reader of today fails on a hello with versions"

## Files

Changed: `chat/protocol/line.ts`, `chat/protocol/session.ts`, `chat/protocol/schema.ts`, `chat/protocol/commands.ts`, `chat/protocol/version.ts`, `chat/protocol/index.ts`. The protocol spec is changed by its own second round, not by this issue.

The sign-in issue 03 adds codes to `chat/protocol/commands.ts` too. Merge the base before review.

## Dependencies

The protocol second round. It lands before wave 2 (spec section 8). No other issue of this spec.
