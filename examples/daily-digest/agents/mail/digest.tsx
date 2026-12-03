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
import {
  condenseDigest,
  type CondensedDigest,
  type DigestContent,
  type ListRow,
} from "./condense"

export type { DigestContent, DigestItem, DigestTopItem } from "./condense"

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

/** The distinct hosts of a link and its other sources, in order. */
function hostsOf(link: string, sources: readonly string[] = []): string[] {
  return [...new Set([link, ...sources].map(hostOf))]
}

function frameOf(
  props: DigestMailProps,
  digest: CondensedDigest
): AgentMailFrame {
  const iso = props.sentAt.toISOString()
  return {
    agentId: props.agentId,
    runNumber: props.runNumber,
    runUrl: props.runUrl,
    headline: digestSentence(digest.count),
    meta: `${iso.slice(0, 10)} · ${iso.slice(11, 16)} UTC`,
  }
}

/** The second line of a list row, or null when the row has none. */
function rowDetail(row: ListRow): string | null {
  if (row.kind === "item") return row.summary ?? null
  const newest = `Newest: ${row.newest}.`
  return row.breakdown === null ? newest : `${row.breakdown}. ${newest}`
}

function rowTitle(row: ListRow): string {
  return row.kind === "item" ? row.title : `${row.title} (${row.count})`
}

const smallMeta = {
  margin: "3px 0 0 16px",
  fontFamily: monoFont,
  fontSize: 11,
  lineHeight: "16px",
  color: mailColors.faint,
} as const

export function DigestMail(props: DigestMailProps) {
  const digest = condenseDigest(props)
  const preview = props.top.map((item) => item.title).join(" · ")
  return (
    <AgentMail {...frameOf(props, digest)} preview={preview}>
      <MailHeading first>matters most</MailHeading>
      {digest.top.map((item, index) => (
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
          {item.older.length === 0 ? null : (
            <Text
              style={{
                margin: "3px 0 0 16px",
                fontSize: 13,
                lineHeight: "19px",
                color: mailColors.muted,
              }}
            >
              Also new: {item.older.join(", ")}.
            </Text>
          )}
          {item.sources === undefined || item.sources.length === 0 ? null : (
            <Text style={smallMeta}>
              {hostsOf(item.link, item.sources).join(" · ")}
            </Text>
          )}
        </Section>
      ))}
      {digest.rows.length === 0 ? null : <MailHeading>also new</MailHeading>}
      {digest.rows.map((row, index) => {
        const detail = rowDetail(row)
        const hosts =
          row.kind === "item"
            ? hostsOf(row.link, row.sources)
            : [hostOf(row.link)]
        return (
          <Row key={index}>
            <Column style={{ padding: "7px 0", verticalAlign: "top" }}>
              <Link
                href={row.link}
                style={{
                  fontSize: 14,
                  lineHeight: "20px",
                  color: mailColors.ink,
                  textDecoration: "underline",
                  textDecorationColor: "#d1d5db",
                }}
              >
                {row.title}
              </Link>
              {row.kind === "releases" ? (
                <span
                  style={{
                    marginLeft: 6,
                    fontFamily: monoFont,
                    fontSize: 11,
                    fontWeight: 600,
                    color: mailColors.muted,
                  }}
                >
                  {row.count}
                </span>
              ) : null}
              {detail === null ? null : (
                <Text
                  style={{
                    margin: "2px 0 0",
                    fontSize: 13,
                    lineHeight: "19px",
                    color: mailColors.muted,
                  }}
                >
                  {detail}
                </Text>
              )}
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
              {hosts.map((host, hostIndex) => (
                <div key={hostIndex}>{host}</div>
              ))}
            </Column>
          </Row>
        )
      })}
    </AgentMail>
  )
}

function bodyText(digest: CondensedDigest): string {
  const lines = ["## matters most", ""]
  for (const item of digest.top) {
    lines.push(`+ ${item.title}`, `  ${item.why}`)
    if (item.older.length > 0) {
      lines.push(`  Also new: ${item.older.join(", ")}.`)
    }
    lines.push(`  ${item.link}`)
    for (const source of item.sources ?? []) lines.push(`  ${source}`)
    lines.push("")
  }
  if (digest.rows.length > 0) lines.push("## also new", "")
  for (const row of digest.rows) {
    lines.push(`- ${rowTitle(row)}`)
    const detail = rowDetail(row)
    if (detail !== null) lines.push(`  ${detail}`)
    lines.push(`  ${row.link}`)
    if (row.kind === "item") {
      for (const source of row.sources ?? []) lines.push(`  ${source}`)
    }
    lines.push("")
  }
  return lines.join("\n")
}

/** The digest as plain text, without the frame. The approval card shows it. */
export function digestBodyText(content: DigestContent): string {
  return bodyText(condenseDigest(content))
}

/** The text part of the digest mail, in the same frame as the HTML part. */
export function digestMailText(props: DigestMailProps): string {
  const digest = condenseDigest(props)
  return agentMailText(frameOf(props, digest), bodyText(digest))
}
