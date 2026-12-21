# The version bump

Status: built in PR 333.
It set 0.1.0-pre.26.

Wave 4. Spec: [findings](../spec.md).

## What

Bump the version in `package.json` in a pull request of its own. Follow `docs/release.md`.

Before you make the branch, look for another session's bump: `git ls-remote origin 'refs/heads/chore/version-*'` and the open pull requests. Do not merge another session's bump.

No tag. The tag waits for the owner's word.

## Why

The host runs a release. The findings code reaches the host only in a new release.

## Acceptance check

- The pull request changes only the version and what `docs/release.md` asks for.
- `bun preflight` passes.

## Tests

None.

## Dependencies

After the six code tasks are on `main`.
