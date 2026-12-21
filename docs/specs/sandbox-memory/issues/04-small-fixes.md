# The small fixes

Status: built in PR 225.

Wave 1. Spec: [sandbox memory](../spec.md).

## What

1. A test that calls `systemd-run` skips when the program is absent. The skip prints a clear line that says why.
2. `bun run lint` passes in a checkout that holds worktrees under `.claude/worktrees`.

## Why

1. In the sandbox the agent wrote a fake `systemd-run`, because `platform/repo/mirror.test.ts` calls it (spec section 2).
2. Lint fails with "Plugin name 'agents' is already registered" when a checkout holds worktrees (spec section 2).

## Acceptance check

- With no `systemd-run` on the `PATH`, `bun run test` passes and prints the skip line.
- `bun run lint` passes in a checkout with a worktree under `.claude/worktrees`.
- `bun preflight` passes.

## Tests

No new test. Each fix shows itself in the checks above.

## Dependencies

None.
