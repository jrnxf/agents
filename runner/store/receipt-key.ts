// The key of the digests of the runner receipts (more drivers issue 11). A
// receipt keeps an HMAC of its command, not the command, and the body of an
// `acp_agent.add` holds the environment of the agent. With a plain SHA-256,
// a guess of a short value could be checked against the digest. The key
// lives beside the store, readable only by the owner of the runner.
import { randomBytes } from "node:crypto"
import { closeSync, openSync, readFileSync, writeSync } from "node:fs"
import { join } from "node:path"

/** The name of the key file in the data folder. */
export const RECEIPT_KEY_FILE = "receipt.key"

const KEY_BYTES = 32

/** Reads the key of the folder, and makes it (mode 0600) when it is missing. */
export function receiptKey(folder: string): Uint8Array {
  const file = join(folder, RECEIPT_KEY_FILE)
  try {
    // `wx`: the open fails when the file is there, so two opens never
    // write two keys.
    const fd = openSync(file, "wx", 0o600)
    try {
      const key = randomBytes(KEY_BYTES)
      writeSync(fd, key)
      return key
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  }
  const key = readFileSync(file)
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `The receipt key ${file} has ${key.length} bytes, not ${KEY_BYTES}.`,
    )
  }
  return key
}
