// The access paths of the hub (sign-in spec 5.3, 5.5 and 5.10). This issue
// builds the redeem of a pairing and the sign out of a device. Issue 07 adds
// the other paths of the access list.
//
// The redeem is a POST on a public path. A GET would let a link preview bot
// use the code before the owner opens the link (spec 5.3). A browser gets its
// credential in an `HttpOnly` cookie, so no script of the page can read it.
// Each other client gets it in the JSON body. No line here logs a code or a
// credential.

import { ACCESS_REFUSAL, redeemSchema } from "@jrnxf/agents/chat/protocol"

import {
  createRedeemLimiter,
  redeemPairing,
  type RedeemInput,
} from "../../access/pairing"
import { removeCredential } from "../../db/access"
import { SESSION_COOKIE } from "../guards"
import { HttpError, json, type Route } from "../router"
import { parseBody, readBody } from "./runs"

import type { Db } from "../../db/pool"

/**
 * 400 days, the cap of Chromium. The hub, not the cookie, decides when the
 * credential ends (spec 5.2).
 */
export const SESSION_MAX_AGE_S = 34_560_000

// The attributes of spec 5.5, and no others. `__Host-` needs `Secure`,
// `Path=/` and no `Domain`, so no other host of the domain can set it.
const cookieAttributes = "Path=/; Secure; HttpOnly; SameSite=Strict"

/** The `Set-Cookie` value that gives a browser its credential. */
export function sessionCookie(credential: string): string {
  return `${SESSION_COOKIE}=${credential}; ${cookieAttributes}; Max-Age=${SESSION_MAX_AGE_S}`
}

/** The `Set-Cookie` value that clears the credential of a browser. */
export const clearedSessionCookie = `${SESSION_COOKIE}=; ${cookieAttributes}; Max-Age=0`

// The body of a redeem is small: a code, a kind, a client and a name.
const maxRedeemBytes = 4 * 1024

// An answer that holds a credential, or that sets one, is never cached.
const noStore = { "cache-control": "no-store" }

export function accessRoutes(deps: { db: Db }): Route[] {
  // One count of failed redeems for the whole hub (spec 5.3, item 6).
  const limiter = createRedeemLimiter()
  return [
    {
      method: "POST",
      path: "/v1/pair/redeem",
      public: true,
      handler: async ({ request }) => {
        const body = parseBody(
          redeemSchema,
          await readBody(request, maxRedeemBytes),
        )
        const input: RedeemInput =
          body.kind === "device"
            ? {
                code: body.code,
                kind: "device",
                client: body.client,
                name: body.name,
              }
            : {
                code: body.code,
                kind: "runner",
                runner: { id: body.runner.id, name: body.runner.name },
              }
        const result = await redeemPairing(deps.db, limiter, input)
        if (!result.ok) {
          throw result.error === "pairing_limit"
            ? new HttpError(
                429,
                ACCESS_REFUSAL.pairingLimit,
                "Too many failed tries. Wait a minute, then try again.",
                { "retry-after": "60" },
              )
            : new HttpError(
                400,
                ACCESS_REFUSAL.pairingInvalid,
                "This code does not work. It is wrong, used or ended.",
              )
        }
        const { id, kind, secret } = result.credential
        if (body.kind === "device" && body.client === "browser") {
          return json(
            { id, kind },
            { headers: { ...noStore, "set-cookie": sessionCookie(secret) } },
          )
        }
        return json({ id, kind, credential: secret }, { headers: noStore })
      },
    },
    {
      // Sign out (spec 5.5): the device that asks removes its own credential.
      // `current` is a name, not an id. The guard checked the credential, and
      // the Origin of a request that carries the cookie.
      method: "DELETE",
      path: "/v1/devices/current",
      handler: async ({ credentialId }) => {
        // Only a device credential reaches this route: the tokens of today
        // have no mark for it, and a runner credential gets 403.
        if (credentialId === null) {
          throw new HttpError(
            403,
            "forbidden",
            "Only a device credential can sign out.",
          )
        }
        await removeCredential(deps.db, credentialId)
        return new Response(null, {
          status: 204,
          headers: { ...noStore, "set-cookie": clearedSessionCookie },
        })
      },
    },
  ]
}
