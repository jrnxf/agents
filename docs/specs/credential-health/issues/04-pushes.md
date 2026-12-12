# The pushes

Wave 3. Spec: [credential health](../spec.md), section 4.6.

## What

1. The notifier handles the `credential` notice: one push at the pause, one at the resume, with the text of spec section 4.6.
2. The notifier sends no "Run failed" push for a failed run whose cause is a credential refusal while its pool is paused.
3. Update `SPEC.md` 5.12 with one line for each push.

## Why

On Dec 4 and 5 the owner got 10 failure pushes and none said "the token is dead". One push that names the fix is the alert. The resume push confirms the fix after a deploy.

## Acceptance check

- The tests below pass.
- A screenshot of each push on a phone, in the pull request. Check each first: no token, no LAN host, no personal data in frame.
- `bun preflight` passes.

## Tests

1. "a dead token sends one push for each run".
2. "a run with no session sends a Run failed push on top of the pause push".

## Dependencies

02 pause and hold. 03 the resume check, for the resume notice.
