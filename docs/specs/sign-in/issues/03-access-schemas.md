# The access schemas and error codes in the protocol

Status: built in PR 546.

Wave 1. Spec: [sign-in and pairing](../spec.md), sections 5.10 (the paths of the hub) and 5.12. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.11 and rule 7.

## What

1. A new file `chat/protocol/access.ts`: the zod schemas of the request and the answer of each path of spec section 5.10, of `POST /v1/pair/redeem` (spec sections 5.5 to 5.8), and of the three runner socket paths `GET`, `PUT` and `DELETE /v1/hub` (spec section 5.8).
2. The redeem body holds `code`, `kind` (`device` or `runner`), and `client` and `name` for a device, or `runner: { id, name }` for a runner. The answer holds the credential, the id and the kind. The schema of a list row has no field for a secret.
3. The error codes of spec section 5.12 join the code list of the protocol: `signin_required`, `credential_kind`, `pairing_invalid`, `pairing_limit` and `runner_mismatch`.
4. `chat/protocol/index.ts` exports the new file.
5. The protocol spec lists the new file and the new codes under its section 5.11, in the same pull request.

## Why

Each app (the web app, the Mac app, the runner and the Expo app later) uses one client code (spec section 5.10). The wire is frozen, and a change to `chat/protocol` goes through the protocol spec (decision 0014, item 5). These are additions only (protocol rule 7). This issue changes the protocol spec in the same pull request. They land first, so issues 04 to 13 build on one set of types.

## Acceptance check

- A list row of `GET /v1/devices` and of `GET /v1/runners/access` has no field that can hold a credential, a digest or a code. A test parses a row with an extra `credential` field and the parsed row has none.
- An old reader skips each new code: a reader that does not know `pairing_limit` still reads the `{ code, message }` of the error.
- `bun preflight` passes.

## Tests

1. "a device list row passes a credential field through to the app"

## Files

New: `chat/protocol/access.ts`. Changed: `chat/protocol/index.ts`, `chat/protocol/commands.ts` (the code list, beside `command_unknown`), `docs/specs/thread-protocol/spec.md` (section 5.11).

As built: the five codes are `ACCESS_REFUSAL` in `chat/protocol/access.ts`, not in `commands.ts`, as the copy codes are `COPY_REFUSAL` in `copy.ts`. `commands.ts` did not change.

## Dependencies

None. It can land beside issue 01.
