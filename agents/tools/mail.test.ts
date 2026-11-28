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
  return createMailSendTool({ config: () => config(overrides), insecure: true })
}

function context(run = "run-1", call = "toolu_01"): ToolContext {
  return {
    run: { id: run },
    agent: { id: "daily-digest" },
    toolCall: { id: call },
    store: { get: async () => null, set: async () => {} },
  }
}

describe("mail.send", () => {
  test("is a write tool with the name mail.send", () => {
    const tool = makeTool()
    expect(tool.name).toBe("mail.send")
    expect(tool.effect).toBe("write")
  })

  test("sends one mail that the server reads", async () => {
    const tool = makeTool()
    const input = tool.input.parse({
      subject: "Digest for today",
      body: "Three new items.",
    })
    const result = await tool.handler(input, context())

    expect(smtp.mails).toHaveLength(1)
    const mail = smtp.mails[0]!
    expect(mail.headers["subject"]).toEqual(["Digest for today"])
    expect(mail.body).toContain("Three new items.")
    expect(mail.envelopeFrom).toBe("agents@example.com")
    expect(result).toEqual({
      sent: true,
      messageId: mailMessageId("run-1", "toolu_01", "agents@example.com"),
    })
  })

  test("sends an html part when the input has one", async () => {
    const tool = makeTool()
    const input = tool.input.parse({
      subject: "S",
      body: "plain text",
      html: "<p>rich text</p>",
    })
    await tool.handler(input, context())
    const mail = smtp.mails[0]!
    expect(mail.headers["content-type"]?.[0]).toContain("multipart/alternative")
    expect(mail.raw).toContain("plain text")
    expect(mail.raw).toContain("<p>rich text</p>")
  })

  test("sends only to the configured address", async () => {
    const tool = makeTool()
    const input = tool.input.parse({
      subject: "S",
      body: "B",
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

  test("the input schema has no recipient field", () => {
    const tool = makeTool()
    expect(Object.keys(tool.input.def.shape).sort()).toEqual([
      "body",
      "html",
      "subject",
    ])
  })

  test("refuses a header injection in the subject", async () => {
    const tool = makeTool()
    const parsed = tool.input.safeParse({
      subject: "Hi\r\nBcc: attacker@example.com",
      body: "B",
    })
    expect(parsed.success).toBe(false)
    expect(smtp.mails).toHaveLength(0)
  })

  test("refuses an empty subject or body", () => {
    const tool = makeTool()
    expect(tool.input.safeParse({ subject: "", body: "B" }).success).toBe(false)
    expect(tool.input.safeParse({ subject: "S", body: "" }).success).toBe(false)
  })

  test("sets the Message-ID from the run and the step", async () => {
    const tool = makeTool()
    const input = tool.input.parse({ subject: "S", body: "B" })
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
    const input = tool.input.parse({ subject: "S", body: "B" })
    const found = await tool.reconcile?.({ ...context(), input })
    expect(found).toBeNull()
    expect(smtp.mails).toHaveLength(0)
  })

  test("an approval view shows the subject and the one address", () => {
    const tool = makeTool()
    const view = tool.approval?.(tool.input.parse({ subject: "S", body: "B" }))
    expect(view?.fields.map((field) => field.value)).toContain("S")
  })

  test("fails with a clear error when the mail config is missing", async () => {
    const tool = createMailSendTool({ config: () => undefined })
    const input = tool.input.parse({ subject: "S", body: "B" })
    await expect(tool.handler(input, context())).rejects.toThrow(/SMTP_HOST/)
  })

  test("fails when the server refuses the login", async () => {
    const tool = makeTool({ password: "wrong" })
    const input = tool.input.parse({ subject: "S", body: "B" })
    await expect(tool.handler(input, context())).rejects.toThrow()
    expect(smtp.mails).toHaveLength(0)
  })
})
