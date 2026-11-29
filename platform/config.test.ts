import { describe, expect, test } from "bun:test"

import { ConfigError, loadConfig } from "./config"

const base = {
  DATABASE_URL: "postgres://user:pw-secret@127.0.0.1:5432/agents",
  PUBLIC_ORIGIN: "https://agents.example.com",
}

const mail = {
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: "587",
  SMTP_USER: "mailer",
  SMTP_PASSWORD: "smtp-secret-value",
  MAIL_FROM: "agents@example.com",
  MAIL_TO: "owner@example.com",
}

const push = {
  VAPID_PUBLIC_KEY: "public-key",
  VAPID_PRIVATE_KEY: "private-key-secret",
  VAPID_SUBJECT: "mailto:owner@example.com",
}

function failure(env: Record<string, string | undefined>): ConfigError {
  try {
    loadConfig(env)
  } catch (error) {
    if (error instanceof ConfigError) return error
    throw error
  }
  throw new Error("expected loadConfig to throw")
}

describe("loadConfig", () => {
  test("applies defaults for a minimal environment", () => {
    const config = loadConfig(base)
    expect(config.databaseUrl).toBe(base.DATABASE_URL)
    expect(config.dataDir).toBe("./data")
    expect(config.publicOrigin).toBe("https://agents.example.com")
    expect(config.listenHost).toBe("127.0.0.1")
    expect(config.listenPort).toBe(3000)
    expect(config.liveRunLimit).toBe(4)
    expect(config.planCeiling).toBe(0.9)
    expect(config.apiCreditMonthlyUsd).toBe(100)
    expect(config.agentPlanUsdPerWeek).toBeUndefined()
    expect(config.planToken).toBeUndefined()
    expect(config.apiKey).toBeUndefined()
    expect(config.mail).toBeUndefined()
    expect(config.push).toBeUndefined()
    expect(config.webhookSecrets).toEqual({})
  })

  test("parses every setting", () => {
    const config = loadConfig({
      ...base,
      ...mail,
      ...push,
      DATA_DIR: "/srv/agents",
      LISTEN_HOST: "192.0.2.10",
      LISTEN_PORT: "8080",
      LIVE_RUN_LIMIT: "9",
      PLAN_CEILING: "0.5",
      AGENT_PLAN_USD_PER_WEEK: "25.5",
      API_CREDIT_MONTHLY_USD: "100",
      CLAUDE_CODE_OAUTH_TOKEN: "plan-token",
      ANTHROPIC_API_KEY: "api-key",
    })
    expect(config.dataDir).toBe("/srv/agents")
    expect(config.listenHost).toBe("192.0.2.10")
    expect(config.listenPort).toBe(8080)
    expect(config.liveRunLimit).toBe(9)
    expect(config.planCeiling).toBe(0.5)
    expect(config.apiCreditMonthlyUsd).toBe(100)
    expect(config.planToken).toBe("plan-token")
    expect(config.apiKey).toBe("api-key")
    expect(config.mail).toEqual({
      host: "smtp.example.com",
      port: 587,
      user: "mailer",
      password: "smtp-secret-value",
      from: "agents@example.com",
      to: "owner@example.com",
    })
    expect(config.push).toEqual({
      publicKey: "public-key",
      privateKey: "private-key-secret",
      subject: "mailto:owner@example.com",
    })
  })

  test("treats empty values as absent", () => {
    const config = loadConfig({
      ...base,
      DATA_DIR: "",
      LIVE_RUN_LIMIT: "",
      ANTHROPIC_API_KEY: "",
      SMTP_HOST: "",
    })
    expect(config.dataDir).toBe("./data")
    expect(config.liveRunLimit).toBe(4)
    expect(config.apiKey).toBeUndefined()
    expect(config.mail).toBeUndefined()
  })

  test("reads one webhook secret per agent id", () => {
    const config = loadConfig({
      ...base,
      WEBHOOK_SECRET_DAILY_DIGEST: "s1",
      WEBHOOK_SECRET_PR_WATCHER: "s2",
      WEBHOOK_SECRET_EMPTY: "",
    })
    expect(config.webhookSecrets).toEqual({
      "daily-digest": "s1",
      "pr-watcher": "s2",
    })
  })

  test("names each missing required variable", () => {
    const error = failure({})
    expect(error.variables).toEqual(["DATABASE_URL", "PUBLIC_ORIGIN"])
  })

  test.each([
    ["LIVE_RUN_LIMIT", "0"],
    ["LIVE_RUN_LIMIT", "10"],
    ["LIVE_RUN_LIMIT", "2.5"],
    ["LIVE_RUN_LIMIT", "many"],
    ["LISTEN_PORT", "70000"],
    ["LISTEN_PORT", "abc"],
    ["PLAN_CEILING", "0"],
    ["PLAN_CEILING", "1.5"],
    ["API_CREDIT_MONTHLY_USD", "-3"],
    ["AGENT_PLAN_USD_PER_WEEK", "0"],
    ["AGENT_PLAN_USD_PER_WEEK", "-3"],
    ["PUBLIC_ORIGIN", "agents.example.com"],
    ["PUBLIC_ORIGIN", "https://agents.example.com/path"],
    ["DATABASE_URL", "not a url"],
  ])("rejects %s=%s by name", (name, value) => {
    const error = failure({ ...base, [name]: value })
    expect(error.variables).toEqual([name])
    expect(error.message).toContain(name)
  })

  test("a half-set mail group names the missing variables", () => {
    const error = failure({
      ...base,
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "587",
    })
    expect(error.variables).toEqual([
      "SMTP_USER",
      "SMTP_PASSWORD",
      "MAIL_FROM",
      "MAIL_TO",
    ])
  })

  test("a half-set push group names the missing variables", () => {
    const error = failure({ ...base, VAPID_PUBLIC_KEY: "k" })
    expect(error.variables).toEqual(["VAPID_PRIVATE_KEY", "VAPID_SUBJECT"])
  })

  test("a secret value never appears in an error message", () => {
    const secrets = [
      "pw-secret-db",
      "smtp-secret-value",
      "private-key-secret",
      "token-secret",
      "hook-secret",
    ]
    const errors = [
      failure({
        DATABASE_URL: `not a url ${secrets[0]}`,
        PUBLIC_ORIGIN: "https://agents.example.com",
        SMTP_PASSWORD: secrets[1],
        VAPID_PRIVATE_KEY: secrets[2],
        CLAUDE_CODE_OAUTH_TOKEN: secrets[3],
        WEBHOOK_SECRET_DAILY_DIGEST: secrets[4],
        LIVE_RUN_LIMIT: secrets[3],
        LISTEN_PORT: secrets[0],
      }),
    ]
    for (const error of errors) {
      for (const secret of secrets) {
        expect(error.message).not.toContain(secret)
        expect(JSON.stringify(error.variables)).not.toContain(secret)
      }
    }
    expect(errors[0]?.variables).toContain("DATABASE_URL")
  })

  test("accepts an origin in any case or with the default port", () => {
    expect(
      loadConfig({ ...base, PUBLIC_ORIGIN: "https://Example.com" }).publicOrigin
    ).toBe("https://example.com")
    expect(
      loadConfig({ ...base, PUBLIC_ORIGIN: "https://example.com:443/" })
        .publicOrigin
    ).toBe("https://example.com")
    expect(
      loadConfig({ ...base, PUBLIC_ORIGIN: "http://example.com:8080" })
        .publicOrigin
    ).toBe("http://example.com:8080")
  })

  test("rejects an origin with a path, query, hash or credentials", () => {
    const cases: [string, string][] = [
      ["https://example.com/app", "path"],
      ["https://example.com/?a=1", "query"],
      ["https://example.com/#top", "hash"],
      ["https://user:pw-secret@example.com", "credentials"],
    ]
    for (const [value, word] of cases) {
      const error = failure({ ...base, PUBLIC_ORIGIN: value })
      expect(error.variables).toEqual(["PUBLIC_ORIGIN"])
      expect(error.message).toContain(word)
      expect(error.message).not.toContain("pw-secret")
    }
  })

  test("a webhook secret name that is no agent id is a config error", () => {
    for (const name of [
      "WEBHOOK_SECRET_DAILY__DIGEST",
      "WEBHOOK_SECRET_DAILY_DIGEST_",
      "WEBHOOK_SECRET_",
    ]) {
      const error = failure({ ...base, [name]: "hook-secret" })
      expect(error.variables).toEqual([name])
      expect(error.message).not.toContain("hook-secret")
    }
  })
})
