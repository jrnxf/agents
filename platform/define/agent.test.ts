import { describe, expect, test } from "bun:test"
import { z } from "zod"

import {
  defineAgent,
  definePlaceholder,
  defineTool,
  effectiveInputSchema,
  manual,
  schedule,
  webhook,
} from "@/platform/define"

const rssFetch = defineTool({
  name: "rss.fetch",
  description: "Fetch one feed.",
  effect: "read",
  input: z.object({ url: z.string() }),
  handler: async (input) => input.url,
})

const mailSend = defineTool({
  name: "mail.send",
  description: "Send one mail.",
  effect: "write",
  input: z.object({ subject: z.string() }),
  handler: async () => "sent",
})

const base = {
  id: "daily-digest",
  description: "Morning summary of feeds",
  model: "haiku",
  pool: "api" as const,
  triggers: [manual({ input: { label: "Note", required: false } })],
  tools: [rssFetch, mailSend],
  budget: { usdPerMonth: 10, atBudget: "queue" as const },
  limits: { maxTurns: 40 },
  title: () => "Digest",
  prompt: () => "Write the digest.",
}

function failure(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    return (error as Error).message
  }
  throw new Error("expected a throw")
}

describe("defineAgent", () => {
  test("defines an agent with the default policy", () => {
    const agent = defineAgent(base)
    expect(agent.kind).toBe("agent")
    expect(agent.policy).toEqual({ "rss.fetch": "auto", "mail.send": "ask" })
  })

  test("the file changes a rule per tool name", () => {
    const agent = defineAgent({ ...base, policy: { "mail.send": "auto" } })
    expect(agent.policy["mail.send"]).toBe("auto")
    expect(agent.policy["rss.fetch"]).toBe("auto")
  })

  test("a policy key without a tool fails and names agent and field", () => {
    const message = failure(() =>
      defineAgent({ ...base, policy: { "kv.get": "auto" } })
    )
    expect(message).toContain("daily-digest")
    expect(message).toContain("policy")
    expect(message).toContain("kv.get")
  })

  test("two tools with one name fail", () => {
    const message = failure(() =>
      defineAgent({ ...base, tools: [rssFetch, rssFetch] })
    )
    expect(message).toContain("daily-digest")
    expect(message).toContain("tools")
    expect(message).toContain("rss.fetch")
  })

  test("the id must be kebab-case", () => {
    for (const id of ["Daily", "daily_digest", "-a", "a--b", ""]) {
      expect(failure(() => defineAgent({ ...base, id }))).toContain("id")
    }
  })

  test("errors name the agent id and the field", () => {
    const cases: [string, Record<string, unknown>][] = [
      ["description", { description: " " }],
      ["model", { model: "" }],
      ["pool", { pool: "free" }],
      ["maxTurns", { limits: { maxTurns: 0 } }],
      ["atBudget", { budget: { usdPerMonth: 10, atBudget: "stop" } }],
      ["usdPerMonth", { budget: { usdPerMonth: -1, atBudget: "ask" } }],
      ["triggers", { triggers: [] }],
    ]
    for (const [field, patch] of cases) {
      const message = failure(() =>
        defineAgent({ ...base, ...patch } as unknown as typeof base)
      )
      expect(message).toContain("daily-digest")
      expect(message).toContain(field)
    }
  })

  test("the budget field must fit the pool", () => {
    const apiWithWeek = failure(() =>
      defineAgent({
        ...base,
        budget: { usdPerWeek: 5, atBudget: "ask" },
      } as unknown as typeof base)
    )
    expect(apiWithWeek).toContain("usdPerMonth")
    const plan = defineAgent({
      ...base,
      pool: "plan",
      budget: { usdPerWeek: 5, atBudget: "ask" },
    } as unknown as typeof base)
    expect(plan.budget).toEqual({ usdPerWeek: 5, atBudget: "ask" })
    const planWithMonth = failure(() =>
      defineAgent({ ...base, pool: "plan" } as unknown as typeof base)
    )
    expect(planWithMonth).toContain("usdPerWeek")
  })

  test("the optional result schema is kept", () => {
    const result = z.object({ sentence: z.string(), foldLabel: z.string() })
    const agent = defineAgent({ ...base, result })
    expect(agent.result).toBe(result)
    expect(defineAgent(base).result).toBeUndefined()
  })

  test("a placeholder has an id, a description and an order", () => {
    const placeholder = definePlaceholder({
      id: "event-watcher",
      description: "Reads events",
      order: 2,
    })
    expect(placeholder.kind).toBe("placeholder")
    expect(placeholder.order).toBe(2)
    expect(
      failure(() =>
        definePlaceholder({ id: "Bad", description: "x", order: 1 })
      )
    ).toContain("id")
    expect(
      failure(() => definePlaceholder({ id: "ok", description: "x", order: 0 }))
    ).toContain("order")
  })
})

describe("effectiveInputSchema", () => {
  test("adds a required reason to an ask tool", () => {
    const agent = defineAgent(base)
    const schema = effectiveInputSchema(agent, mailSend)
    expect(
      schema.safeParse({ subject: "Hi", reason: "The digest is ready" }).success
    ).toBe(true)
    expect(schema.safeParse({ subject: "Hi" }).success).toBe(false)
    expect(schema.safeParse({ subject: "Hi", reason: "" }).success).toBe(false)
  })

  test("leaves an auto tool unchanged", () => {
    const agent = defineAgent(base)
    expect(effectiveInputSchema(agent, rssFetch)).toBe(rssFetch.input)
    const auto = defineAgent({ ...base, policy: { "mail.send": "auto" } })
    expect(effectiveInputSchema(auto, mailSend)).toBe(mailSend.input)
  })

  test("fails when an ask tool has no object schema", () => {
    const odd = defineTool({
      name: "odd.tool",
      description: "x",
      effect: "write",
      input: z.string(),
      handler: async () => null,
    })
    const message = failure(() => defineAgent({ ...base, tools: [odd] }))
    expect(message).toContain("daily-digest")
    expect(message).toContain("odd.tool")
    expect(message).toContain("object")
  })

  test("fails when the tool already has a reason field", () => {
    const clash = defineTool({
      name: "odd.clash",
      description: "x",
      effect: "write",
      input: z.object({ reason: z.string() }),
      handler: async () => null,
    })
    expect(failure(() => defineAgent({ ...base, tools: [clash] }))).toContain(
      "reason"
    )
  })
})

describe("defineAgent hardening", () => {
  test("a policy key from Object.prototype is not a tool", () => {
    const message = failure(() =>
      defineAgent({
        ...base,
        policy: { toString: "auto" } as unknown as Record<string, "auto">,
      })
    )
    expect(message).toContain("policy")
  })

  test("freezes the nested arrays and objects but not the caller's arrays", () => {
    const tools = [rssFetch, mailSend]
    const triggers = [manual()]
    const agent = defineAgent({ ...base, tools, triggers })
    expect(() => (agent.tools as unknown[]).push(rssFetch)).toThrow(TypeError)
    expect(() => (agent.triggers as unknown[]).push(manual())).toThrow(
      TypeError
    )
    expect(Object.isFrozen(agent.limits)).toBe(true)
    expect(Object.isFrozen(agent.budget)).toBe(true)
    expect(Object.isFrozen(agent.policy)).toBe(true)
    expect(Object.isFrozen(tools)).toBe(false)
    expect(Object.isFrozen(triggers)).toBe(false)
  })
})

describe("schedule catch-up window", () => {
  const daily = (catchUp: string, cron = "0 7 * * *") =>
    schedule({ cron, timeZone: "America/New_York", catchUp })

  test("a window shorter than the period is accepted", () => {
    expect(() =>
      defineAgent({ ...base, triggers: [daily("22h")] })
    ).not.toThrow()
  })

  test("a window as long as the shortest gap fails and names agent and field", () => {
    // The spring day is 23 hours long in this zone.
    const message = failure(() =>
      defineAgent({ ...base, triggers: [manual(), daily("23h")] })
    )
    expect(message).toContain("daily-digest")
    expect(message).toContain("triggers[1].catchUp")
    expect(message).toContain("shorter than the period")
  })

  test("an irregular schedule uses its shortest gap", () => {
    const irregular = "0 9,10 * * 1-5"
    expect(() =>
      defineAgent({ ...base, triggers: [daily("30m", irregular)] })
    ).not.toThrow()
    expect(
      failure(() =>
        defineAgent({ ...base, triggers: [daily("1h", irregular)] })
      )
    ).toContain("triggers[0].catchUp")
  })
})

describe("schedule catch-up window of a rare schedule", () => {
  const yearly = (catchUp: string, cron: string) =>
    schedule({ cron, timeZone: "UTC", catchUp })

  test("a yearly schedule refuses a window of 400 days and takes one of 300", () => {
    expect(
      failure(() =>
        defineAgent({ ...base, triggers: [yearly("400d", "0 0 1 1 *")] })
      )
    ).toContain("triggers[0].catchUp")
    expect(() =>
      defineAgent({ ...base, triggers: [yearly("300d", "0 0 1 1 *")] })
    ).not.toThrow()
  })

  test("a schedule of 29 February refuses a window of four years", () => {
    expect(
      failure(() =>
        defineAgent({ ...base, triggers: [yearly("1500d", "0 0 29 2 *")] })
      )
    ).toContain("triggers[0].catchUp")
  })
})

describe("triggers", () => {
  test("schedule accepts exact zone names only", () => {
    const ok = { cron: "0 7 * * *", catchUp: "12h" }
    for (const timeZone of [
      "Etc/UTC",
      "UTC",
      "Europe/Berlin",
      "Asia/Kolkata",
    ]) {
      expect(schedule({ ...ok, timeZone }).timeZone).toBe(timeZone)
    }
    for (const timeZone of ["+01:00", "europe/berlin", "utc"]) {
      expect(failure(() => schedule({ ...ok, timeZone }))).toContain("timeZone")
    }
  })

  test("schedule parses catchUp into milliseconds", () => {
    const trigger = schedule({
      cron: "0 7 * * *",
      timeZone: "Etc/UTC",
      catchUp: "12h",
    })
    expect(trigger.kind).toBe("schedule")
    expect(trigger.catchUpMs).toBe(12 * 3_600_000)
    expect(
      schedule({
        cron: "*/5 * * * *",
        timeZone: "Europe/Berlin",
        catchUp: "30m",
      }).catchUpMs
    ).toBe(1_800_000)
    expect(
      schedule({
        cron: "0 7 * * 1",
        timeZone: "America/New_York",
        catchUp: "2d",
      }).catchUpMs
    ).toBe(172_800_000)
  })

  test("schedule rejects bad input and names the field", () => {
    const ok = { cron: "0 7 * * *", timeZone: "Etc/UTC", catchUp: "12h" }
    expect(failure(() => schedule({ ...ok, cron: "0 7 * *" }))).toContain(
      "cron"
    )
    expect(failure(() => schedule({ ...ok, cron: "99 7 * * *" }))).toContain(
      "cron"
    )
    expect(failure(() => schedule({ ...ok, timeZone: "Mars/Base" }))).toContain(
      "timeZone"
    )
    expect(failure(() => schedule({ ...ok, catchUp: "12" }))).toContain(
      "catchUp"
    )
    expect(failure(() => schedule({ ...ok, catchUp: "0h" }))).toContain(
      "catchUp"
    )
  })

  test("webhook has defaults", () => {
    const trigger = webhook()
    expect(trigger.kind).toBe("webhook")
    expect(trigger.signatureHeader).toBe("x-signature-256")
    expect(trigger.deliveryIdHeader).toBe("x-delivery-id")
  })

  test("manual keeps the input label", () => {
    const trigger = manual({ input: { label: "Note", required: true } })
    expect(trigger.kind).toBe("manual")
    expect(trigger.input).toEqual({ label: "Note", required: true })
    expect(manual().input).toBeUndefined()
    expect(
      failure(() => manual({ input: { label: " ", required: false } }))
    ).toContain("label")
  })
})
