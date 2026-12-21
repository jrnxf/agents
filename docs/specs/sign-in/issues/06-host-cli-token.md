# The command line of the host sends the runs token

Status: not built.

Wave 2. Spec: [sign-in and pairing](../spec.md), section 5.13, decision 6.2 item 10, and "done when" item 8.

## What

1. `agents runs`, `agents reminders` and `agents tickets` read `RUNS_API_TOKEN` (or the ticket token, for a route that takes only it) from the env file of the host, and send it as a bearer on each call. They read the env file the same way the service does.
2. Each route that these commands call carries the mark of the token they send. A call to a route with no such mark is a finding of this issue: mark the route, or change the command.
3. `scripts/tape.ts` sends the runs token the same way.
4. `docs/host.md`: "Access to the console" says that the console has a sign-in, and that the first pairing is `agents pair` on the host. "The runs token and trusted peers" says that the runs token is required for the command line, on the host too.
5. A clear error when the token is missing: "Set RUNS_API_TOKEN in the env file of the host. The hub needs it since the sign-in." The command exits non-zero.

## Why

Loopback no longer proves the owner after issue 04 (spec section 5.13). The command line of the host uses the runs token that exists today, so it needs no new kind of credential (decision 6.2 item 10).

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**Each request proves who sent it.** The hub answers no request without a credential, a token of today on its own routes, or a public path. The peer address never replaces a credential."
- "**The network gate stays.** Sign-in is a second wall inside it, not a reason to open the hub to the internet."

Checks:

- `agents runs` on the host works with the runs token, and fails with 401 without it, against a service with issue 04. ("Done when" item 8.)
- Before issue 04 lands, the commands still work: a token on a marked route passes today.
- `bun preflight` passes.

## Tests

1. "agents runs on the host sends no token after the sign-in"

## Files

Changed: `platform/runs/service-client.ts`, `platform/runs/cli.ts`, `platform/reminders/cli.ts`, `platform/tickets/cli.ts`, `platform/service-address.ts`, `scripts/tape.ts`, the route files whose routes the commands call, `docs/host.md`.

## Dependencies

None. Land it before issue 04, or in the same release.
