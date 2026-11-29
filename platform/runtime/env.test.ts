import { describe, expect, test } from "bun:test"

import { buildChildEnv, MissingCredentialError } from "./env"

const planToken = "plan-token-value-for-tests"
const apiKey = "api-key-value-for-tests"
const configDir = "/home/user/data/claude-config"

// A process env as the service could see it: the allowlisted names, the
// credentials, and the variables that must not pass.
const source = {
  PATH: "/usr/bin:/bin",
  HOME: "/home/user",
  LANG: "en_US.UTF-8",
  TZ: "Etc/UTC",
  HTTPS_PROXY: "http://192.0.2.10:3128",
  CLAUDE_CODE_OAUTH_TOKEN: planToken,
  ANTHROPIC_API_KEY: apiKey,
  CLAUDE_CONFIG_DIR: "/home/user/.claude",
  CLAUDE_CODE_USE_BEDROCK: "1",
  ANTHROPIC_BASE_URL: "https://example.com",
  ANTHROPIC_AUTH_TOKEN: "another-secret",
  anthropic_model: "lowercase-is-also-blocked",
  DATABASE_URL: "postgres://user:secret@192.0.2.1/agents",
  SMTP_PASSWORD: "mail-secret",
  VAPID_PRIVATE_KEY: "push-secret",
  WEBHOOK_SECRET_DAILY_DIGEST: "hook-secret",
}

const credentials = { planToken, apiKey }

function claudeNames(env: Record<string, string>): string[] {
  return Object.keys(env)
    .filter((name) => /^(claude|anthropic)/i.test(name))
    .sort()
}

describe("buildChildEnv", () => {
  test("the plan pool gets only the OAuth token and the config dir", () => {
    const env = buildChildEnv({ pool: "plan", credentials, configDir, source })
    expect(claudeNames(env)).toEqual([
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CONFIG_DIR",
    ])
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(planToken)
    expect(env.CLAUDE_CONFIG_DIR).toBe(configDir)
  })

  test("the API pool gets only the API key and the config dir", () => {
    const env = buildChildEnv({ pool: "api", credentials, configDir, source })
    expect(claudeNames(env)).toEqual(["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR"])
    expect(env.ANTHROPIC_API_KEY).toBe(apiKey)
  })

  test("the config dir is the one of the service, never the one of the source", () => {
    const env = buildChildEnv({ pool: "plan", credentials, configDir, source })
    expect(env.CLAUDE_CONFIG_DIR).toBe(configDir)
  })

  test("only allowlisted names pass from the source", () => {
    const env = buildChildEnv({ pool: "plan", credentials, configDir, source })
    expect(env).toEqual({
      PATH: "/usr/bin:/bin",
      HOME: "/home/user",
      LANG: "en_US.UTF-8",
      TZ: "Etc/UTC",
      HTTPS_PROXY: "http://192.0.2.10:3128",
      CLAUDE_CODE_OAUTH_TOKEN: planToken,
      CLAUDE_CONFIG_DIR: configDir,
    })
  })

  test("the credential comes from the config, not from the source", () => {
    const env = buildChildEnv({
      pool: "api",
      credentials: { apiKey: "from-config" },
      configDir,
      source,
    })
    expect(env.ANTHROPIC_API_KEY).toBe("from-config")
  })

  test("a missing plan token names the variable and holds no value", () => {
    let caught: unknown
    try {
      buildChildEnv({
        pool: "plan",
        credentials: { apiKey },
        configDir,
        source,
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(MissingCredentialError)
    const error = caught as MissingCredentialError
    expect(error.variable).toBe("CLAUDE_CODE_OAUTH_TOKEN")
    expect(error.message).toContain("CLAUDE_CODE_OAUTH_TOKEN")
    expect(error.message).toContain("plan pool")
    for (const secret of Object.values(source)) {
      expect(error.message).not.toContain(secret)
    }
  })

  test("a missing API key names the variable and holds no value", () => {
    expect(() =>
      buildChildEnv({
        pool: "api",
        credentials: { planToken },
        configDir,
        source,
      })
    ).toThrow(new MissingCredentialError("api", "ANTHROPIC_API_KEY").message)
    try {
      buildChildEnv({
        pool: "api",
        credentials: { planToken },
        configDir,
        source,
      })
    } catch (error) {
      expect((error as Error).message).not.toContain(planToken)
    }
  })

  test("an empty credential counts as missing", () => {
    expect(() =>
      buildChildEnv({
        pool: "plan",
        credentials: { planToken: "" },
        configDir,
        source,
      })
    ).toThrow(MissingCredentialError)
  })

  test("the config dir must be absolute", () => {
    expect(() =>
      buildChildEnv({
        pool: "plan",
        credentials,
        configDir: "data/claude-config",
        source,
      })
    ).toThrow("absolute")
  })
})
