import { createHash } from "node:crypto"

/**
 * The revision of a ticket (ticket loop spec 5.1): the SHA-256 of its title
 * and body, in hex. The list pins it, and the dispatcher compares the live
 * revision with the pinned one. The two texts are hashed as a JSON pair, so
 * the title "ab" with the body "c" and the title "a" with the body "bc" get
 * different revisions.
 */
export function ticketRevision(title: string, body: string): string {
  return createHash("sha256")
    .update(JSON.stringify([title, body]))
    .digest("hex")
}
