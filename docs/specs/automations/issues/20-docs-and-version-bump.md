# The docs and the version bump

Status: planned.

Wave 5. Spec: [automations](../spec.md), section 8.

## What

1. The README and the docs describe automations: the three ways to make one, the two weights, the limits and the rule that a run waits for its machine.
2. The protocol spec, the hub copy spec and the tools for threads spec hold each change of this build.
3. The version bump, in its own pull request. The tag waits for the owner's word.

## Why

A release needs its docs, and each protocol change must be in the protocol spec.

## Acceptance check

- `bun preflight` passes.

## Tests

None.

## Dependencies

Each other task.
