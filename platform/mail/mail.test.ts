import { describe, expect, test } from "bun:test"
import { createElement } from "react"

import { AgentMail, agentMailText, renderMailHtml, runLink } from "."

const frame = {
  agentId: "daily-digest",
  runNumber: 3,
  runUrl: "https://agents.example.com/runs/r-1",
  headline: "Digest sent, 4 items",
  meta: "2025-11-29 · 07:00 UTC",
}

describe("agent mail", () => {
  test("the text part has the header, the body and the run link", () => {
    expect(agentMailText(frame, "## all new\n\n- One\n\n")).toBe(
      [
        "daily-digest / run #3",
        "Digest sent, 4 items",
        "2025-11-29 · 07:00 UTC",
        "",
        "## all new",
        "",
        "- One",
        "",
        "Open the run: https://agents.example.com/runs/r-1",
        "",
      ].join("\n"),
    )
  })

  test("the text part leaves out what it does not know", () => {
    const text = agentMailText(
      { ...frame, runNumber: undefined, runUrl: undefined },
      "Body",
    )
    expect(text).toBe(
      "daily-digest / run\nDigest sent, 4 items\n2025-11-29 · 07:00 UTC\n\nBody\n",
    )
  })

  test("the HTML part has the header, the children and the footer link", async () => {
    const html = await renderMailHtml(
      createElement(AgentMail, {
        ...frame,
        preview: "One · Two",
        // oxlint-disable-next-line react/no-children-prop -- AgentMail types children as a prop
        children: "The body",
      }),
    )
    expect(html).toContain("run #3")
    expect(html).toContain("Digest sent, 4 items")
    expect(html).toContain("The body")
    expect(html).toContain("One · Two")
    expect(html).toContain('href="https://agents.example.com/runs/r-1"')

    const bare = await renderMailHtml(
      createElement(AgentMail, {
        ...frame,
        runUrl: undefined,
        preview: "P",
        // oxlint-disable-next-line react/no-children-prop -- AgentMail types children as a prop
        children: "The body",
      }),
    )
    expect(bare).not.toMatch(/<a[\s>]/)
  })

  test("a run link matches the route of the run view", () => {
    expect(runLink("https://agents.example.com", "a b/c")).toBe(
      "https://agents.example.com/runs/a%20b%2Fc",
    )
  })
})
