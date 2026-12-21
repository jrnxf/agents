# The version bump

Status: built in PR 325.
It set 0.1.0-pre.25, which holds PRs 307 and 308.

Wave 3. Spec: [run outcomes](../spec.md).

## What

Bump the version in `package.json` in a pull request of its own. Follow `docs/release.md`.

Before you make the branch, look for another session's bump: `git ls-remote origin 'refs/heads/chore/version-*'` and the open pull requests. Do not merge another session's bump.

No tag. The tag waits for the owner's word.

## Why

The host runs a release. The outcome code reaches the host only in a new release.

## Acceptance check

- The pull request changes only the version and what `docs/release.md` asks for.
- `bun preflight` passes.

## Tests

None.

## Dependencies

After the code tasks are on `main`.
