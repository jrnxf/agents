// The router's model call (model pick spec 5): one Agent SDK query() on the
// host, with the credential of the agent's pool, no tools, one turn, no
// settings and a JSON schema. The answer is the structured output only.

import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk"

import { buildChildEnv, type Credentials } from "../runtime/env"
import { prepareRunDirs } from "../runtime/options"

import type { RouterCall } from "./router"

export type SdkRouterDeps = {
  /** The data dir of the service, for the config dir and a work dir. */
  dataDir: string
  credentials: Credentials
  /** The env of the service, for the allowlisted names. */
  sourceEnv: Record<string, string | undefined>
  query?: typeof sdkQuery
  executable?: string
}

// The work dir of the router. An agent id is kebab-case, so it cannot take
// this name.
const routerDir = ".model-pick"

export function createSdkRouterCall(deps: SdkRouterDeps): RouterCall {
  const query = deps.query ?? sdkQuery
  return async ({ model, pool, prompt, schema, signal }) => {
    const dirs = prepareRunDirs(deps.dataDir, routerDir)
    const abortController = new AbortController()
    const abort = () => abortController.abort()
    signal.addEventListener("abort", abort, { once: true })
    try {
      const messages = query({
        prompt,
        options: {
          model,
          maxTurns: 1,
          cwd: dirs.cwd,
          env: buildChildEnv({
            pool,
            credentials: deps.credentials,
            configDir: dirs.configDir,
            source: deps.sourceEnv,
          }),
          settingSources: [],
          strictMcpConfig: true,
          tools: [],
          permissionMode: "default",
          persistSession: false,
          abortController,
          outputFormat: { type: "json_schema", schema },
          ...(deps.executable
            ? { pathToClaudeCodeExecutable: deps.executable }
            : {}),
        },
      })
      for await (const message of messages) {
        if (message.type !== "result") continue
        if (message.subtype !== "success") {
          throw new Error(`the model call ended with ${message.subtype}`)
        }
        return {
          output: message.structured_output,
          usd: message.total_cost_usd,
          inputTokens:
            message.usage.input_tokens +
            (message.usage.cache_read_input_tokens ?? 0) +
            (message.usage.cache_creation_input_tokens ?? 0),
          outputTokens: message.usage.output_tokens,
        }
      }
      throw new Error("the model call gave no result")
    } finally {
      signal.removeEventListener("abort", abort)
    }
  }
}
