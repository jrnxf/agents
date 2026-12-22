# The protocol additions of the hub copy

Status: built in PR 547.

Wave 1. Spec: [the hub copy and the mailbox](../spec.md), sections 5.2 (the close codes), 5.4, 5.12 and 5.13, and the owner's pick 6.1.4. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.2, 5.5, 5.7, 5.8, 5.10 and 5.11, rule 7.

## What

This issue builds the five items of spec section 5.13 in `chat/protocol`. Each one is an optional field or a new frame.

1. `hello.versions: { min, max }`, in `chat/protocol/line.ts`. A runner with no field speaks only `version`. A pure function picks the highest version that both sides speak, or none.
2. `owner.name` on the state and the summary of the hub.
3. A `machine` frame, runner to hub: `{ turns, cpu, memory: { used, total }, disk: { free } }`.
4. A new kind of `from`: `{ kind: "device", device, name, client }`, on a command and on `user.message`. It joins `MessageFrom` in `chat/protocol/session.ts` and `messageFromSchema` in `chat/protocol/schema.ts`.
5. The close codes of spec section 5.2 (4400, 4401, 4403, 4409, 4426) as named constants, and the codes `runner_removed` and `file_pending` in the code list of `chat/protocol/commands.ts`.
6. The protocol spec takes the five items in the same pull request: the version range in its section 5.10, the `machine` frame in its section 5.7, `owner.name` in its section 5.8, the device kind of `from` in its sections 5.2 and 5.5, and the codes in its section 5.11.

## The protocol spec

The wire is frozen, and a change to `chat/protocol` goes through the protocol spec (decision 0014, item 5). Each item is an optional field or a new frame, so it fits protocol rule 7. So this issue changes `chat/protocol` and `docs/specs/thread-protocol/spec.md` together, in one pull request, as sign-in issue 03 and notes issue 01 do.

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

Changed: `chat/protocol/line.ts`, `chat/protocol/session.ts`, `chat/protocol/schema.ts`, `chat/protocol/commands.ts`, `chat/protocol/version.ts`, `chat/protocol/index.ts`, `docs/specs/thread-protocol/spec.md`.

The sign-in issue 03 and the notes issue 01 change `chat/protocol` and the protocol spec too. Merge the base before review.

## Dependencies

None. It lands before wave 2 (spec section 8).

## What changed in the build

- `owner.name` lives on `threadOwnerSchema` in `chat/protocol/thread.ts`, a file that the list above leaves out. The state and the summary of the hub share that object, so one optional field serves both.
- The spec says to skip a frame type that a side does not know (hub copy spec 5.4), and to close the line with 4400 on a frame that fails its schema (5.2). `readFrame` in `chat/protocol/line.ts` tells the two apart, so the `machine` frame (and each later frame) costs an older hub nothing.
- `hello` refuses a `version` outside its own `versions`, so two readers cannot get two answers. The runner sends its highest version as `version`.
- `cpu` of the `machine` frame is the share of all the cores in use, from 0 to 1. Memory and disk are in bytes.
- The `device` of a `from` is a UUID (the credential id of the sign-in spec). Any text passes as its `client`.
- The fixtures under `tests/fixtures/protocol` get `hub-copy` files for each new shape.
- Left for the mailbox line issue (07): the runner queue (`fromHeading` and the steer rule in `runner/queue/queue.ts`) treats each `from` as "not the owner". A device message is the owner's words, so that issue must exempt the `device` kind before the hub sends one.
