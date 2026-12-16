# The version bump

Wave 4. Spec: [credential health](../spec.md).

Status: done. 0.1.0-pre.30 holds all five code tasks.

## What

Bump the version in `package.json` in a pull request of its own. Follow `docs/release.md`.

Before you make the branch, look for another session's bump: `git ls-remote origin 'refs/heads/chore/version-*'` and the open pull requests. Do not merge another session's bump.

No tag. The tag waits for the owner's word.

## Why

The host runs a release. The credential health code reaches the host only in a new release.

## Acceptance check

- The pull request changes only the version and what `docs/release.md` asks for.
- `bun preflight` passes.

## Tests

None.

## Dependencies

After the five code tasks are on `main`.
