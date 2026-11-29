import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"

import type { ToolContext } from "@/platform/define"
import {
  decodedMail,
  smtpTestAuth,
  startSmtpServer,
  type TestSmtpServer,
} from "@/tests/support/smtp"

import { createMailSendTool, mailMessageId, type MailConfig } from "./mail"

let smtp: TestSmtpServer

beforeAll(async () => {
  smtp = await startSmtpServer()
})

afterAll(async () => {
  await smtp.stop()
})

beforeEach(() => {
  smtp.mails.length = 0
})

function config(overrides: Partial<MailConfig> = {}): MailConfig {
  return {
    host: smtp.host,
    port: smtp.port,
    user: smtpTestAuth.user,
    password: smtpTestAuth.password,
    from: "agents@example.com",
    to: "owner@example.com",
    ...overrides,
  }
}

function makeTool(overrides: Partial<MailConfig> = {}) {
  return createMailSendTool({
    config: () => config(overrides),
    publicOrigin: () => "https://agents.example.com",
    now: () => new Date("2025-11-29T07:00:00Z"),
    insecure: true,
  })
}

function context(
  run = "run-1",
  call = "toolu_01",
  number?: number
): ToolContext {
  return {
    run: { id: run, number },
    agent: { id: "daily-digest" },
    toolCall: { id: call },
    store: { get: async () => null, set: async () => {} },
  }
}

const digest = {
  subject: "Digest for 2025-11-29",
  top: [
    {
      title: "New ferry route opens",
      link: "https://example.com/posts/ferry",
      why: "It cuts the trip to the island in half.",
    },
  ],
  items: [
    {
      title: "New ferry route opens",
      link: "https://example.com/posts/ferry",
      summary: "A second boat runs every hour from Monday.",
    },
    {
      title: "Library hours change",
      link: "https://news.example.org/library",
      summary: "The branch opens at nine on weekdays.",
    },
  ],
}

describe("mail.send", () => {
  test("is a write tool with the name mail.send", () => {
    const tool = makeTool()
    expect(tool.name).toBe("mail.send")
    expect(tool.effect).toBe("write")
  })

  test("sends one mail with a text part and an HTML part", async () => {
    const tool = makeTool()
    const result = await tool.handler(
      tool.input.parse(digest),
      context("run-1", "toolu_01", 12)
    )

    expect(smtp.mails).toHaveLength(1)
    const mail = smtp.mails[0]!
    expect(mail.headers["subject"]).toEqual(["Digest for 2025-11-29"])
    expect(mail.headers["content-type"]?.[0]).toContain("multipart/alternative")
    expect(mail.envelopeFrom).toBe("agents@example.com")
    const raw = decodedMail(mail.raw)
    // The text part.
    expect(raw).toContain("daily-digest / run #12")
    expect(raw).toContain("Digest sent, 2 items")
    expect(raw).toContain("2025-11-29 · 07:00 UTC")
    expect(raw).toContain("+ New ferry route opens")
    expect(raw).toContain("- Library hours change")
    expect(raw).toContain("Open the run: https://agents.example.com/runs/run-1")
    // The HTML part.
    expect(raw).toContain("<html")
    expect(raw).toContain("## matters most")
    expect(raw).toContain("It cuts the trip to the island in half.")
    expect(raw).toContain("news.example.org")
    expect(raw).toContain('href="https://agents.example.com/runs/run-1"')
    expect(result).toEqual({
      sent: true,
      messageId: mailMessageId("run-1", "toolu_01", "agents@example.com"),
    })
  })

  test("leaves out the run number and the run link when they are unknown", async () => {
    const tool = createMailSendTool({
      config: () => config(),
      publicOrigin: () => undefined,
      insecure: true,
    })
    await tool.handler(tool.input.parse(digest), context())
    const raw = decodedMail(smtp.mails[0]!.raw)
    expect(raw).toContain("daily-digest / run\r\n")
    expect(raw).not.toContain("Open the run")
    expect(raw).not.toContain("open run")
  })

  test("sends only to the configured address", async () => {
    const tool = makeTool()
    const input = tool.input.parse({
      ...digest,
      // None of these fields is part of the input.
      to: "other@example.com",
      cc: "cc@example.com",
      bcc: "bcc@example.com",
      recipient: "other@example.com",
    })
    await tool.handler(input, context())

    const mail = smtp.mails[0]!
    expect(mail.envelopeTo).toEqual(["owner@example.com"])
    expect(mail.headers["to"]).toEqual(["owner@example.com"])
    expect(mail.headers["cc"]).toBeUndefined()
    expect(mail.headers["bcc"]).toBeUndefined()
    expect(mail.raw).not.toContain("other@example.com")
    expect(mail.raw).not.toContain("bcc@example.com")
  })

  test("the input schema has no recipient field and no free HTML", () => {
    const tool = makeTool()
    expect(Object.keys(tool.input.def.shape).sort()).toEqual([
      "items",
      "subject",
      "top",
    ])
  })

  test("refuses a header injection in the subject", async () => {
    const tool = makeTool()
    const parsed = tool.input.safeParse({
      ...digest,
      subject: "Hi\r\nBcc: attacker@example.com",
    })
    expect(parsed.success).toBe(false)
    expect(smtp.mails).toHaveLength(0)
  })

  test("refuses a link that is not http or https", () => {
    const tool = makeTool()
    for (const link of [
      "javascript:alert(1)",
      "data:text/html,x",
      "ftp://example.com/a",
    ]) {
      const parsed = tool.input.safeParse({
        ...digest,
        items: [{ title: "T", link, summary: "S" }],
      })
      expect(parsed.success).toBe(false)
    }
  })

  test("refuses an empty subject, no top item, more than 3 top items or no item", () => {
    const tool = makeTool()
    const top = digest.top[0]!
    expect(tool.input.safeParse({ ...digest, subject: "" }).success).toBe(false)
    expect(tool.input.safeParse({ ...digest, top: [] }).success).toBe(false)
    expect(
      tool.input.safeParse({ ...digest, top: [top, top, top, top] }).success
    ).toBe(false)
    expect(tool.input.safeParse({ ...digest, items: [] }).success).toBe(false)
  })

  test("refuses a summary on more than one line", () => {
    const tool = makeTool()
    const parsed = tool.input.safeParse({
      ...digest,
      items: [{ title: "T", link: "https://example.com/", summary: "a\nb" }],
    })
    expect(parsed.success).toBe(false)
  })

  test("sets the Message-ID from the run and the step", async () => {
    const tool = makeTool()
    const input = tool.input.parse(digest)
    await tool.handler(input, context("run-7", "toolu_abc"))
    await tool.handler(input, context("run-7", "toolu_abc"))
    await tool.handler(input, context("run-7", "toolu_def"))
    await tool.handler(input, context("run-8", "toolu_abc"))

    const ids = smtp.mails.map((mail) => mail.headers["message-id"]?.[0])
    expect(ids[0]).toBe("<run-7.toolu_abc@example.com>")
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
    expect(ids[3]).not.toBe(ids[0])
  })

  test("builds a Message-ID that is safe in a header", () => {
    expect(mailMessageId("a b<c>", "x\r\ny", "Agents <a@example.com>")).toBe(
      "<a-b-c-.x--y@example.com>"
    )
    expect(mailMessageId("r", "c", "no-address")).toBe("<r.c@agents.invalid>")
  })

  test("reconcile cannot find an earlier mail and returns null", async () => {
    const tool = makeTool()
    const input = tool.input.parse(digest)
    const found = await tool.reconcile?.({ ...context(), input })
    expect(found).toBeNull()
    expect(smtp.mails).toHaveLength(0)
  })

  test("an approval view shows the subject and the digest as text", () => {
    const tool = makeTool()
    const view = tool.approval?.(tool.input.parse(digest))
    expect(view?.fields.map((field) => field.value)).toContain(
      "Digest for 2025-11-29"
    )
    expect(view?.body).toContain("## matters most")
    expect(view?.body).toContain("- Library hours change")
  })

  test("fails with a clear error when the mail config is missing", async () => {
    const tool = createMailSendTool({ config: () => undefined })
    const input = tool.input.parse(digest)
    await expect(tool.handler(input, context())).rejects.toThrow(/SMTP_HOST/)
  })

  test("fails when the server refuses the login", async () => {
    const tool = makeTool({ password: "wrong" })
    const input = tool.input.parse(digest)
    await expect(tool.handler(input, context())).rejects.toThrow()
    expect(smtp.mails).toHaveLength(0)
  })
})
