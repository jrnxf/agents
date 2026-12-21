# The pool parent limit

Status: built in PR 244.

Wave 2. Spec: [sandbox memory](../spec.md).

## What

Put all sandbox containers under one parent cgroup. The memory limit of that parent is the pool.

1. First, a probe: does rootless Podman accept a parent cgroup with a memory limit for its containers?
2. If the probe fails, stop and report. Do not build a workaround.
3. If it passes, start each sandbox under the parent, with the limit from `SANDBOX_MEMORY_TOTAL_MB`.

## Why

Admission adds the hard limits of the live sandboxes (spec section 2). It keeps the sum under the pool, but the kernel does not. A parent limit makes the kernel hold the pool too. Hard limits stay (an owner decision, spec section 3).

## Acceptance check

- The probe result is in the pull request, or in the report if it fails.
- With the probe passed: each sandbox container sits under the parent cgroup, and the parent has the pool as its memory limit.
- `bun preflight` passes.

## Tests

Name a bug for each new test (`docs/testing.md`).

## Dependencies

After the scratch volume and the memory record are on `main`. Changes `platform/sandbox/podman.ts`, as the kill order does.
