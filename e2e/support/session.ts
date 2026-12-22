// The signed-in browser of the browser tests. Each route of the service
// needs a device credential (sign-in spec 5.9), and a browser holds it in
// the session cookie. The fake service pairs one device at its start.

import { SESSION_COOKIE } from "../../platform/http/guards"

/** The storage state of a browser that holds this session cookie. */
export function signedInState(session: string) {
  return {
    cookies: [
      {
        name: SESSION_COOKIE,
        value: session,
        // A cookie belongs to a host, not to a port.
        domain: "127.0.0.1",
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: true,
        sameSite: "Strict" as const,
      },
    ],
    origins: [],
  }
}

/**
 * The storage state of the shared service of the global setup, which
 * publishes its session in E2E_SESSION (e2e/support/service.ts).
 */
export function sharedState() {
  return signedInState(process.env.E2E_SESSION ?? "")
}
