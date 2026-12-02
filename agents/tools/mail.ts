// The `mail.send` tool of the daily digest (spec 8, assumption A2). It sends
// one mail over SMTP to the one address in the config. The recipient is never
// part of the input, so the model cannot pick another address. The model gives
// the items as data, and agents/mail/digest.tsx renders the HTML part and the
// text part, so every digest has the same look.

import { createTransport } from "nodemailer"
import { createElement } from "react"
import { z } from "zod"

import { defineTool } from "@jrnxf/agents/define"
import {
  mailConfig,
  publicOrigin,
  renderMailHtml,
  runLink,
  type MailConfig,
} from "@jrnxf/agents/mail"

import { DigestMail, digestBodyText, digestMailText } from "../mail/digest"

export type { MailConfig }

export type MailSendToolOptions = {
  /** Gives the mail config, or undefined when it is not set. */
  config?: () => MailConfig | undefined
  /** Gives PUBLIC_ORIGIN, for the link to the run. Undefined leaves it out. */
  publicOrigin?: () => string | undefined
  /** The clock of the send time in the header. */
  now?: () => Date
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

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(singleLine, { message: "The text must be one line." })

// Only a web link. A javascript: or data: link never reaches the mail.
const link = z
  .url({ protocol: /^https?$/ })
  .max(2000)
  .describe("The link of the item, http or https.")

// The same story in other feeds. The mail shows one row with every host.
const sources = z
  .array(link)
  .max(10)
  .optional()
  .describe(
    "The links of the same story in other feeds. Give the story once, and put the other links here."
  )

const input = z.object({
  subject: line(300).describe("The subject of the mail, on one line."),
  top: z
    .array(
      z.object({
        title: line(300),
        link,
        why: line(500).describe("Why the item matters, in one sentence."),
        sources,
      })
    )
    .min(1)
    .max(3)
    .describe("The one to three items that matter most."),
  items: z
    .array(
      z.object({
        title: line(300),
        link,
        summary: line(500)
          .optional()
          .describe(
            "A short summary on one line. Leave it out when it would only repeat the title."
          ),
        sources,
      })
    )
    .max(200)
    .describe(
      "Every other new item, in feed order, newest first. The platform groups releases of one project into one row."
    ),
})

export function createMailSendTool(options: MailSendToolOptions = {}) {
  const getConfig = options.config ?? mailConfig
  const getOrigin = options.publicOrigin ?? publicOrigin
  const now = options.now ?? (() => new Date())

  return defineTool({
    name: "mail.send",
    description:
      "Send the digest mail to the owner. Give the items as data: the platform lays out the mail. The recipient is fixed in the platform config and is not an input.",
    effect: "write",
    input,
    approval: (args) => ({
      question: "Send this mail to the owner?",
      effect: "Sends 1 mail to the owner. Nothing else changes.",
      fields: [{ label: "Subject", value: args.subject }],
      body: digestBodyText(args),
    }),
    // SMTP has no way to ask a server if a mail went out, and the sender
    // cannot read the mailbox of the owner (assumption A1 and risk U2). No
    // source says if the earlier attempt took effect, so this returns null.
    // The platform then asks the owner. The fixed Message-ID makes a repeat
    // visible in the mailbox. A2 decides if a better source exists.
    reconcile: () => null,
    handler: async (args, { run, agent, toolCall }) => {
      const config = getConfig()
      if (config === undefined) {
        throw new Error(
          "Mail is not set up. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, MAIL_FROM and MAIL_TO."
        )
      }
      const origin = getOrigin()
      const props = {
        top: args.top,
        items: args.items,
        agentId: agent.id,
        runNumber: run.number,
        runUrl: origin === undefined ? undefined : runLink(origin, run.id),
        sentAt: now(),
      }
      const html = await renderMailHtml(createElement(DigestMail, props))
      const text = digestMailText(props)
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
          text,
          html,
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
