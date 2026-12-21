# The scratch volume

Status: built in PR 229.

Wave 1. Spec: [sandbox memory](../spec.md).

## What

Mount `/tmp` of a sandbox from a second disk volume of the run, in place of the tmpfs.

1. Each run gets a scratch volume next to its work volume. `/tmp` mounts from it.
2. The run end removes the scratch volume. This holds also when the run keeps its work volume.
3. The sweeper removes a scratch volume that a crash left behind.
4. The disk measurement and the disk limit of a run count both volumes.
5. The home entry of the sandbox user (`PASSWD_ENTRY` in `platform/sandbox/podman.ts`) points at `/tmp`. It still works.

## Why

`/tmp` is a tmpfs with no size, and the memory limit has no swap. Each file in `/tmp` is memory of the run (spec section 2). The owner chose a volume of its own, not `TMPDIR` (an owner decision, spec section 3).

## Acceptance check

- The three bug tests below pass.
- A file written to `/tmp` in a sandbox does not raise the memory use of its container.
- `bun preflight` passes.

## Tests

Each test carries its bug name:

1. "a file in /tmp counts as memory of the run"
2. "scratch files stay on the host after a run ends"
3. "a run fills the disk through /tmp past its disk limit"

## Dependencies

None. The memory record, the pool parent limit and the kill order also change `platform/sandbox/podman.ts`. Expect a conflict.
