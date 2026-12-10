# The version bump

Wave 3. Spec: [sandbox memory](../spec.md).

## What

Bump the version in `package.json` in a pull request of its own. Follow `docs/release.md`.

No tag. The tag waits for the owner's word.

## Why

The host runs a release. The wave 1 code reaches the host only in a new release.

## Acceptance check

- The pull request changes only the version and what `docs/release.md` asks for.
- `bun preflight` passes.

## Tests

None.

## Dependencies

After the wave 1 code is on `main`: the scratch volume, the memory record, the one test cluster and the small fixes.
