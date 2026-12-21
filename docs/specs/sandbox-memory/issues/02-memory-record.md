# The memory record

Status: built in PR 242.
The memory record shares its pull request with the kill order.

Wave 1. Spec: [sandbox memory](../spec.md).

## What

1. At the end of each sandbox run, read `memory.peak` and the `oom_kill` count (from `memory.events`) of the container.
2. Store both with the run.
3. Show the peak on the run page, next to the workspace facts.
4. A memory kill gets its own failure reason. It names the peak and the limit.
5. The hint of a memory kill says: raise `workspace.limits.memoryMb`.
6. A kill of a command that leaves `claude` alive is also recorded.

## Why

The platform records no memory peak and no kill count. Run 17 showed only "exit code 137". The one hint for sandbox memory says "lower" (spec section 2). Each later sizing choice must rest on a recorded number.

## Acceptance check

- The two bug tests below pass.
- The run page of a sandbox run shows its memory peak.
- `bun preflight` passes.

## Tests

Each test carries its bug name:

1. "a run dies from memory and the owner sees only exit code 137"
2. "the hint tells the owner to lower a limit that was too low"

## Dependencies

None. The scratch volume, the pool parent limit and the kill order also change `platform/sandbox/podman.ts`. Expect a conflict.
