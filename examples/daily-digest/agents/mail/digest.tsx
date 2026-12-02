// The digest mail of the daily-digest agent, in the shared agent mail frame
// of `@jrnxf/agents/mail`. The model gives the items as data. This file turns
// them into the HTML part and the text part, so every digest has the same look.

import { Column, Link, Row, Section, Text } from "@react-email/components"

import {
  AgentMail,
  MailHeading,
  agentMailText,
  mailColors,
  monoFont,
  type AgentMailFrame,
} from "@jrnxf/agents/mail"

import { digestSentence } from "../digest-prompt"

/** One new item, with its one-line summary. */
export type DigestItem = { title: string; link: string; summary: string }

/** One of the items that matter most, with the reason in one sentence. */
export type DigestTopItem = { title: string; link: string; why: string }

export type DigestContent = {
  top: readonly DigestTopItem[]
  items: readonly DigestItem[]
}

export type DigestMailProps = DigestContent & {
  agentId: string
  runNumber?: number
  runUrl?: string
  /** The time of the send. The header shows it in UTC. */
  sentAt: Date
}

/** The host name of a link, or the link itself when it does not parse. */
export function hostOf(link: string): string {
  try {
    return new URL(link).hostname
  } catch {
    return link
  }
}

function frameOf(props: DigestMailProps): AgentMailFrame {
  const iso = props.sentAt.toISOString()
  return {
    agentId: props.agentId,
    runNumber: props.runNumber,
    runUrl: props.runUrl,
    headline: digestSentence(props.items.length),
    meta: `${iso.slice(0, 10)} · ${iso.slice(11, 16)} UTC`,
  }
}

export function DigestMail(props: DigestMailProps) {
  const preview = props.top.map((item) => item.title).join(" · ")
  return (
    <AgentMail {...frameOf(props)} preview={preview}>
      <MailHeading first>matters most</MailHeading>
      {props.top.map((item, index) => (
        <Section key={index} style={{ marginBottom: 16 }}>
          <Link
            href={item.link}
            style={{
              fontSize: 16,
              lineHeight: "22px",
              fontWeight: 600,
              color: mailColors.ink,
              textDecoration: "none",
            }}
          >
            <span style={{ color: mailColors.green, fontFamily: monoFont }}>
              +{" "}
            </span>
            {item.title}
          </Link>
          <Text
            style={{
              margin: "4px 0 0 16px",
              fontSize: 14,
              lineHeight: "21px",
              color: mailColors.body,
            }}
          >
            {item.why}
          </Text>
        </Section>
      ))}
      <MailHeading>all new</MailHeading>
      {props.items.map((item, index) => (
        <Row key={index}>
          <Column style={{ padding: "7px 0", verticalAlign: "top" }}>
            <Link
              href={item.link}
              style={{
                fontSize: 14,
                lineHeight: "20px",
                color: mailColors.ink,
                textDecoration: "underline",
                textDecorationColor: "#d1d5db",
              }}
            >
              {item.title}
            </Link>
            <Text
              style={{
                margin: "2px 0 0",
                fontSize: 13,
                lineHeight: "19px",
                color: mailColors.muted,
              }}
            >
              {item.summary}
            </Text>
          </Column>
          <Column
            style={{
              width: 140,
              padding: "10px 0 7px 12px",
              textAlign: "right",
              verticalAlign: "top",
              fontFamily: monoFont,
              fontSize: 11,
              color: mailColors.faint,
            }}
          >
            {hostOf(item.link)}
          </Column>
        </Row>
      ))}
    </AgentMail>
  )
}

/** The digest as plain text, without the frame. The approval card shows it. */
export function digestBodyText(content: DigestContent): string {
  const lines = ["## matters most", ""]
  for (const item of content.top) {
    lines.push(`+ ${item.title}`, `  ${item.why}`, `  ${item.link}`, "")
  }
  lines.push("## all new", "")
  for (const item of content.items) {
    lines.push(`- ${item.title}`, `  ${item.summary}`, `  ${item.link}`, "")
  }
  return lines.join("\n")
}

/** The text part of the digest mail, in the same frame as the HTML part. */
export function digestMailText(props: DigestMailProps): string {
  return agentMailText(frameOf(props), digestBodyText(props))
}
