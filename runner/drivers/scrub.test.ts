import { expect, test } from "bun:test"

import { scrubSecrets } from "./scrub"

// Bug risk: the stderr tail of an agent goes into a failure line that the
// owner can share, and the agent gets the keys of the runner.
test("the stderr tail of an ACP agent shows no key of the runner or the agent", () => {
  const tail = [
    "401: bad key sk-test-runner-0123456789",
    "using token agent-own-secret-value",
    "HOME is /home/user, PATH=/usr/bin:/bin",
    "mail login smtp-pass-0123456789 and pat-github-0123456789",
    "remote https://ghp_tokenvalue1234567@github.com/o/r.git",
    "db postgres://app:hunter2hunter2@db.example.com/main",
    "proxy -https://u:dashpass99@proxy.example.com",
    "remote ssh://git@github.com/o/r.git",
  ].join("\n")
  const clean = scrubSecrets(
    tail,
    {
      OPENAI_API_KEY: "sk-test-runner-0123456789",
      HOME: "/home/user",
      PATH: "/usr/bin:/bin",
      GH_TOKEN: "short",
      SMTP_PASS: "smtp-pass-0123456789",
      GITHUB_PAT: "pat-github-0123456789",
    },
    { AGENT_CONFIG: "agent-own-secret-value" },
  )
  expect(clean).not.toContain("sk-test-runner")
  expect(clean).not.toContain("agent-own-secret")
  expect(clean).not.toContain("smtp-pass")
  expect(clean).not.toContain("pat-github")
  expect(clean).not.toContain("ghp_tokenvalue")
  expect(clean).not.toContain("hunter2")
  expect(clean).toContain("postgres://app:[redacted]@db.example.com")
  expect(clean).not.toContain("dashpass99")
  expect(clean).toContain("ssh://git@github.com")
  expect(clean).toContain("/home/user")
  expect(clean).toContain("/usr/bin:/bin")
})
