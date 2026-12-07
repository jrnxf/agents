// A local SMTP server for tests. It listens on 127.0.0.1 with a free port,
// accepts the test login below, and keeps every mail that it receives. It
// reads the raw message and splits the headers by text, so it needs no mail
// parser.

import { SMTPServer } from "smtp-server"

export const smtpTestAuth = {
  user: "test-user",
  password: "test-password",
} as const

export type ReceivedMail = {
  /** The address of the envelope sender (MAIL FROM). */
  envelopeFrom: string
  /** The addresses of the envelope (RCPT TO). */
  envelopeTo: string[]
  /** The whole message as the server received it. */
  raw: string
  /** The unfolded headers. A name maps to every value in the order received. */
  headers: Record<string, string[]>
  /** The part after the first empty line. */
  body: string
}

export type TestSmtpServer = {
  host: string
  port: number
  mails: ReceivedMail[]
  stop: () => Promise<void>
}

function parseMessage(raw: string) {
  const split = raw.search(/\r?\n\r?\n/)
  const head = split === -1 ? raw : raw.slice(0, split)
  const body = split === -1 ? "" : raw.slice(split).replace(/^\r?\n\r?\n/, "")
  const unfolded = head.replace(/\r?\n[ \t]+/g, " ")
  const headers: Record<string, string[]> = {}
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":")
    if (colon <= 0) continue
    const name = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    ;(headers[name] ??= []).push(value)
  }
  return { headers, body }
}

export async function startSmtpServer(): Promise<TestSmtpServer> {
  const mails: ReceivedMail[] = []
  const server = new SMTPServer({
    // The server offers no TLS, so the test login goes over plain text on
    // the loopback address.
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    authOptional: true,
    onAuth(auth, _session, callback) {
      if (
        auth.username === smtpTestAuth.user &&
        auth.password === smtpTestAuth.password
      ) {
        callback(null, { user: auth.username })
      } else {
        callback(new Error("Invalid login."))
      }
    },
    onData(stream, session, callback) {
      const chunks: Buffer[] = []
      stream.on("data", (chunk: Buffer) => chunks.push(chunk))
      stream.on("error", callback)
      stream.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8")
        const { headers, body } = parseMessage(raw)
        mails.push({
          envelopeFrom:
            session.envelope.mailFrom === false
              ? ""
              : session.envelope.mailFrom.address,
          envelopeTo: session.envelope.rcptTo.map((to) => to.address),
          raw,
          headers,
          body,
        })
        callback()
      })
    },
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.server.address()
  if (address === null || typeof address === "string") {
    throw new Error("The test SMTP server has no port.")
  }

  return {
    host: "127.0.0.1",
    port: address.port,
    mails,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      }),
  }
}

// The raw mail with the quoted-printable parts decoded: the soft breaks gone
// and each =XX escape back to its byte, read as UTF-8.
export function decodedMail(raw: string): string {
  const text = raw.replaceAll("=\r\n", "")
  const bytes: number[] = []
  for (let at = 0; at < text.length; at++) {
    const hex = /^=([0-9A-F]{2})/.exec(text.slice(at, at + 3))?.[1]
    if (hex === undefined) {
      bytes.push(...Buffer.from(text.charAt(at), "utf8"))
    } else {
      bytes.push(Number.parseInt(hex, 16))
      at += 2
    }
  }
  return Buffer.from(bytes).toString("utf8")
}
