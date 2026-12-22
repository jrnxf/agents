# The access tables and the credential code

Status: built in PR 551.

Wave 1. Spec: [sign-in and pairing](../spec.md), sections 5.2, 5.3 (items 2, 4, 5 and 6) and 5.10 (the tables). The owner's pick: section 6.1.1.

## What

1. `access_credentials` and `access_pairings` in `platform/db/schema.ts`, with the columns of spec section 5.10, and a new migration in `platform/db/migrations/`. `digest` is unique in each table. `runner_id` is unique.
2. `push_subscriptions` gets a nullable `device_id`, in the same migration.
3. A table `hub_identity` with one row, in the same migration: `id` (a UUID that the hub makes at its first start) and `created_at`. `GET /v1/info` of issue 04 reads it, and the runner checks it in `welcome` (issue 13).
4. `platform/access/credential.ts` (new): make a credential (`agd_` or `agr_`, then 32 random bytes in base64url), its SHA-256 digest, and a check by digest with one indexed read. The check returns the id, the kind and the runner id, or nothing. It treats a credential with no use for 30 days as expired.
5. The last use: the check writes `last_used_at` and `last_address` at most one time a minute for each credential.
6. `platform/access/pairing.ts` (new): make a pairing code (12 characters of Crockford base32, 60 bits), its digest, and a reader of a typed code. The reader ignores case, dashes and spaces, and reads `O` as `0` and `I` and `L` as `1`. A pairing ends 10 minutes after it is made.
7. The redeem in one transaction: check the digest, the time and the kind, mark the pairing used, and make the credential. A runner redeem binds the credential to the runner id and replaces the credential of an earlier pairing of the same runner id.
8. The limit: 10 failed redeems in the last minute for the whole hub, then each redeem fails with `pairing_limit` until the minute passes. The counter lives in the memory of the service, not in Postgres. A restart of the service resets it.
9. Each query uses Drizzle in `platform/db/` (`platform/db/access.ts`, new), through `run()` of `platform/db/pool`.

## Why

Each later issue of this spec reads these tables or calls this code. The owner picked an opaque random secret for each device, stored as a digest (spec section 6.1.1). The store comes first, so the command line of issue 02 and the proof of issue 04 share one check.

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**One credential for each device and each runner.** Two devices never share one. So the owner removes one device and the others keep working."
- "**The hub keeps no secret it can give back.** It stores a SHA-256 digest of each credential and each pairing code. A list shows metadata only."
- The credential, spec section 5.2: "A credential is 32 random bytes in base64url, after a prefix that names its kind: `agd_` for a device, `agr_` for a runner." "The hub stores the SHA-256 digest of the credential". "The secret is shown one time, in the answer of the redeem." "A credential that has not been used for 30 days stops working."
- The pairing, spec section 5.3: "A pairing lasts 10 minutes, and it works one time." "The hub refuses a redeem after 10 failed redeems in the last minute, for the whole hub, with 429."

Checks:

- No column of either table holds a credential or a pairing code in plain text. A test reads each row after a redeem and finds neither secret.
- A second redeem of one code fails. A redeem after 10 minutes fails. A redeem of a device code as a runner fails. Each failure is the same `pairing_invalid`.
- A second pairing of one runner id leaves one credential row for that runner. The first credential no longer checks.
- The hub id stays the same across a restart of the service.
- `bun preflight` passes.

## Tests

1. "a used pairing code makes a second credential"
2. "a credential with no use for 30 days still works"
3. "a second pairing of the same runner leaves the first runner credential working"
4. "a code typed in lower case with dashes and an O for a zero does not redeem"

## Files

New: `platform/access/credential.ts`, `platform/access/pairing.ts`, `platform/db/access.ts`, a migration in `platform/db/migrations/` (check main and the open branches for the next free number). Changed: `platform/db/schema.ts`, `platform/db/push.ts` (the `device_id` column).

## Dependencies

None.
