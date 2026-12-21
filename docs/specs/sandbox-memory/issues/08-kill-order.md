# The kill order

Status: built in PR 242.

Wave 2. Spec: [sandbox memory](../spec.md).

## What

A memory kill takes the command that the agent runs, not `claude`.

1. First, a probe: can the sandbox set `oom_score_adj` so that the kernel picks the command before `claude`?
2. If the probe fails, stop and report. Do not build a workaround.
3. If it passes, give `claude` a low score and the commands a high one.

## Why

Run 17 lost all of its work when the kill took `claude` (spec section 2). When the kill takes only the command, `claude` sees a failed command and can go on. The memory record stores such a kill (the memory record task).

## Acceptance check

- The probe result is in the pull request, or in the report if it fails.
- With the probe passed: a command that goes over the limit dies, and `claude` stays alive.
- `bun preflight` passes.

## Tests

Name a bug for each new test (`docs/testing.md`).

## Dependencies

After the scratch volume and the memory record are on `main`. Changes `platform/sandbox/podman.ts`, as the pool parent limit does.
