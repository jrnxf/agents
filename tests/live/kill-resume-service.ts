import { query, type Options } from "@anthropic-ai/claude-agent-sdk"
// The service process of tests/live/kill-resume.live.ts: platform/main.ts
// with the agents of tests/live/agents. The test kills it with SIGKILL and
// starts it again on the same database and data dir.
//
// With no setup token and no API key, the run uses the stored login of the
// machine, as the other live tests do: the service gets a placeholder token,
// and the query takes the credential and the config dir out of the env of
// the child.
import { join } from "node:path"

import { startService, stopOnSignals } from "@/platform/main"
import { configDirVariable } from "@/platform/runtime/env"

const planVariable = "CLAUDE_CODE_OAUTH_TOKEN"
const apiVariable = "ANTHROPIC_API_KEY"

const hasCredential =
  (process.env[planVariable] ?? "") !== "" ||
  (process.env[apiVariable] ?? "") !== ""

function withoutCredential(options: Options | undefined): Options | undefined {
  if (options?.env === undefined) return options
  const env = { ...options.env }
  delete env[planVariable]
  delete env[apiVariable]
  delete env[configDirVariable]
  return { ...options, env }
}

const service = await startService({
  env: hasCredential
    ? process.env
    : { ...process.env, [planVariable]: "placeholder-for-the-stored-login" },
  agentsDir: join(import.meta.dir, "agents"),
  staticDir: join(import.meta.dir, "../../web/dist"),
  query: hasCredential
    ? undefined
    : (params) =>
        query({ ...params, options: withoutCredential(params.options) }),
  log: (line) => console.log(line),
})
console.log(`ready ${service.url} recovered=${service.recovered.join(",")}`)

stopOnSignals(service)
