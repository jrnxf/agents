// The `mail.send` tool of the daily digest (spec 8, assumption A2). It sends
// one mail over SMTP to the one address in the config. The recipient is never
// part of the input, so the model cannot pick another address.

import { createTransport } from "nodemailer"
import { z } from "zod"

import { loadConfig } from "@/platform/config"
import { defineTool } from "@/platform/define"

export type MailConfig = {
  host: string
  port: number
  user: string
  password: string
  /** The sender. Plain `a@b` or `Name <a@b>`. */
  from: string
  /** The one address that gets every mail. */
  to: string
}

export type MailSendToolOptions = {
  /** Gives the mail config, or undefined when it is not set. */
  config?: () => MailConfig | undefined
  /**
   * Skips TLS. For a test server on the loopback address only. Without it,
   * port 465 uses TLS at once and every other port must offer STARTTLS, so the
   * password never goes out in plain text.
   */
  insecure?: boolean
}

const fallbackDomain = "agents.invalid"

// The domain of the sender, or a fixed reserved domain when there is none.
function domainOf(from: string): string {
  const match = /@([A-Za-z0-9.-]+)>?\s*$/.exec(from.trim())
  return match?.[1] ?? fallbackDomain
}

function safe(part: string): string {
  return part.replaceAll(/[^A-Za-z0-9._-]/g, "-")
}

/**
 * The Message-ID of the mail of one call: the run id and the tool call id (the
 * step), in the domain of the sender. The same run and step give the same id,
 * so a repeat shows in the mailbox as a second mail with the same id.
 */
export function mailMessageId(
  runId: string,
  toolCallId: string,
  from: string
): string {
  return `<${safe(runId)}.${safe(toolCallId)}@${domainOf(from)}>`
}

const singleLine = (value: string) => !/[\r\n]/.test(value)

const input = z.object({
  subject: z
    .string()
    .min(1)
    .max(300)
    .refine(singleLine, { message: "The subject must be one line." })
    .describe("The subject of the mail, on one line."),
  body: z.string().min(1).describe("The text of the mail."),
  html: z
    .string()
    .min(1)
    .optional()
    .describe("The same mail as HTML. Optional. The text part is still sent."),
})

function configFromEnvironment(): MailConfig | undefined {
  return loadConfig(process.env).mail
}

export function createMailSendTool(options: MailSendToolOptions = {}) {
  const getConfig = options.config ?? configFromEnvironment

  return defineTool({
    name: "mail.send",
    description:
      "Send one mail to the owner. The recipient is fixed in the platform config and is not an input.",
    effect: "write",
    input,
    approval: (args) => ({
      question: "Send this mail to the owner?",
      effect: "Sends 1 mail to the owner. Nothing else changes.",
      fields: [{ label: "Subject", value: args.subject }],
      body: args.body,
    }),
    // SMTP has no way to ask a server if a mail went out, and the sender
    // cannot read the mailbox of the owner (assumption A1 and risk U2). No
    // source says if the earlier attempt took effect, so this returns null.
    // The platform then asks the owner. The fixed Message-ID makes a repeat
    // visible in the mailbox. A2 decides if a better source exists.
    reconcile: () => null,
    handler: async (args, { run, toolCall }) => {
      const config = getConfig()
      if (config === undefined) {
        throw new Error(
          "Mail is not set up. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, MAIL_FROM and MAIL_TO."
        )
      }
      const transport = createTransport({
        host: config.host,
        port: config.port,
        secure: !options.insecure && config.port === 465,
        ignoreTLS: options.insecure === true,
        requireTLS: !options.insecure && config.port !== 465,
        auth: { user: config.user, pass: config.password },
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      })
      const messageId = mailMessageId(run.id, toolCall.id, config.from)
      try {
        await transport.sendMail({
          from: config.from,
          to: config.to,
          subject: args.subject,
          text: args.body,
          html: args.html,
          messageId,
        })
      } finally {
        transport.close()
      }
      return { sent: true, messageId }
    },
  })
}

export const mailSend = createMailSendTool()
