// The push of a new pairing (sign-in spec 5.10): each other device that has
// push hears of each device or runner that pairs, so the owner learns at once
// of a pairing they did not make. It names the new device and holds no code
// and no credential.

import type { AccessKind } from "../db/access"
import type { Notification } from "./channel"

// The access list of Settings shows the new device at the top.
const settingsUrl = "/settings"

export function pairingPush(paired: {
  kind: AccessKind
  name: string
}): Notification {
  return {
    title: `A new ${paired.kind} paired: ${paired.name}.`,
    body: "Not you? Remove it in Settings.",
    url: settingsUrl,
  }
}
