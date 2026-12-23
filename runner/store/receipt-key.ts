// The key of the digests of the runner receipts (more drivers issue 11). A
// receipt keeps an HMAC of its command, not the command, and the body of an
// `acp_agent.add` holds the environment of the agent. With a plain SHA-256,
// a guess of a short value could be checked against the digest. The key
// lives beside the store, readable only by the owner of the runner.
import { randomBytes } from "node:crypto"
import {
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs"
import { join } from "node:path"

/** The name of the key file in the data folder. */
export const RECEIPT_KEY_FILE = "receipt.key"

const KEY_BYTES = 32

/** Reads the key of the folder, and makes it (mode 0600) when it is missing. */
export function receiptKey(folder: string): Uint8Array {
  const file = join(folder, RECEIPT_KEY_FILE)
  try {
    return readKey(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  makeKey(file)
  return readKey(file)
}

/**
 * Writes a new key to a file of this process, then links it to `file`. A
 * crash in the write leaves only the file of the process, never an empty
 * key. The link fails when the key is there, so two opens never write two
 * keys: the caller reads the one that is there.
 */
function makeKey(file: string): void {
  const temp = `${file}.${process.pid}.tmp`
  // The file of an earlier process that had the same id and crashed.
  rmSync(temp, { force: true })
  try {
    const fd = openSync(temp, "wx", 0o600)
    try {
      const key = randomBytes(KEY_BYTES)
      if (writeSync(fd, key) !== KEY_BYTES) {
        throw new Error(`The receipt key ${temp} was not written in full.`)
      }
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    try {
      linkSync(temp, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
  } finally {
    rmSync(temp, { force: true })
  }
}

/** Reads the key, and makes the file readable only by its owner. */
function readKey(file: string): Uint8Array {
  const fd = openSync(file, "r")
  try {
    // A copy or a restore can give the file a wider mode.
    if ((fstatSync(fd).mode & 0o777 & ~0o600) !== 0) fchmodSync(fd, 0o600)
    const key = readFileSync(fd)
    if (key.length !== KEY_BYTES) {
      throw new Error(
        `The receipt key ${file} has ${key.length} bytes, not ${KEY_BYTES}.`,
      )
    }
    return key
  } finally {
    closeSync(fd)
  }
}
