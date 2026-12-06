// The shared frame of every mail that an agent sends: a dark band with the
// agent, the run and the result sentence, a white body, and a footer with the
// link to the run. A mail template puts its sections inside it. The text part
// of a mail uses the same header and footer, from `agentMailText`.

import {
  Body,
  Container,
  Head,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from "@react-email/components"

import type { ReactNode } from "react"

export const mailColors = {
  ink: "#111111",
  body: "#374151",
  muted: "#6b7280",
  faint: "#9ca3af",
  line: "#e5e7eb",
  green: "#16a34a",
} as const

export const sansFont =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Helvetica, Arial, sans-serif'
export const monoFont =
  "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

/** The facts that the header and the footer of an agent mail show. */
export type AgentMailFrame = {
  agentId: string
  /** The number of the run. The header leaves it out when it is not known. */
  runNumber?: number
  /** The full link to the run. The footer leaves it out when it is not known. */
  runUrl?: string
  /** The big line of the header, such as the result sentence of the run. */
  headline: string
  /** The small line under the headline, such as the date and the time. */
  meta: string
}

export type AgentMailProps = AgentMailFrame & {
  /** The line that a mail app shows next to the subject. */
  preview: string
  children: ReactNode
}

function runLabel(runNumber: number | undefined): string {
  return runNumber === undefined ? "run" : `run #${runNumber}`
}

export function AgentMail(props: AgentMailProps) {
  return (
    <Html lang="en">
      <Head />
      <Preview>{props.preview}</Preview>
      <Body
        style={{
          backgroundColor: "#ffffff",
          margin: 0,
          padding: "24px 12px",
          fontFamily: sansFont,
        }}
      >
        <Container
          style={{
            maxWidth: 560,
            border: `1px solid ${mailColors.line}`,
            borderRadius: 10,
            overflow: "hidden",
          }}
        >
          <Section style={{ backgroundColor: "#0a0a0a", padding: "18px 24px" }}>
            <Text
              style={{
                margin: 0,
                fontFamily: monoFont,
                fontSize: 13,
                color: "#a3a3a3",
              }}
            >
              <span style={{ color: "#4ade80" }}>●</span> {props.agentId}{" "}
              <span style={{ color: "#525252" }}>/</span>{" "}
              {runLabel(props.runNumber)}
            </Text>
            <Text
              style={{
                margin: "8px 0 0",
                fontSize: 22,
                lineHeight: "28px",
                fontWeight: 650,
                color: "#fafafa",
                letterSpacing: "-0.01em",
              }}
            >
              {props.headline}
            </Text>
            <Text
              style={{
                margin: "2px 0 0",
                fontFamily: monoFont,
                fontSize: 12,
                color: "#737373",
              }}
            >
              {props.meta}
            </Text>
          </Section>
          <Section style={{ padding: "20px 24px 4px" }}>
            {props.children}
          </Section>
          {props.runUrl === undefined ? null : (
            <Section
              style={{
                borderTop: `1px solid ${mailColors.line}`,
                padding: "12px 24px",
                backgroundColor: "#fafafa",
              }}
            >
              <Text
                style={{
                  margin: 0,
                  fontFamily: monoFont,
                  fontSize: 12,
                  color: mailColors.muted,
                }}
              >
                <Link href={props.runUrl} style={{ color: mailColors.ink }}>
                  open run →
                </Link>
              </Text>
            </Section>
          )}
        </Container>
      </Body>
    </Html>
  )
}

/** A section label in the style of a heading in a changelog: "## label". */
export function MailHeading(props: { children: string; first?: boolean }) {
  return (
    <Text
      style={{
        margin: props.first === true ? "0 0 10px" : "8px 0 6px",
        fontFamily: monoFont,
        fontSize: 12,
        color: mailColors.muted,
      }}
    >
      ## {props.children}
    </Text>
  )
}

/**
 * The text part of an agent mail: the same header and footer as the HTML
 * part, around the text of the template.
 */
export function agentMailText(frame: AgentMailFrame, body: string): string {
  const lines = [
    `${frame.agentId} / ${runLabel(frame.runNumber)}`,
    frame.headline,
    frame.meta,
    "",
    body.trimEnd(),
  ]
  if (frame.runUrl !== undefined)
    lines.push("", `Open the run: ${frame.runUrl}`)
  return `${lines.join("\n")}\n`
}
