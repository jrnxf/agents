# Agents

This page explains how to write an agent for `@jrnxf/agents`. An agent is one TypeScript file in the `agents/` folder of your project. Its default export is the result of `defineAgent`. The `agents` command loads each file at start. A new agent needs no change to the app or the console.

[examples/starter](../examples/starter) is the smallest project. [examples/daily-digest](../examples/daily-digest) is a full one, with its own tools, a mail template, a result and tests.

## The project

Your project needs these parts:

- `package.json` with `@jrnxf/agents` as a dependency. The app has `zod`, `react` and `react-dom` as peer dependencies, so your project installs them too. One copy of each is then shared by the app and your agents. Until the app is on npm, the dependency is `file:` and the path of a tarball from `bun pm pack` in a clone of the app. After a new pack with the same version, run `bun install --force`. A plain `bun install` keeps the old copy, because the name of the tarball is the same.
- `tsconfig.json` with a module resolution that reads the `exports` map of the package: `bundler`, `node16` or `nodenext`. The package exports TypeScript source. The starter uses `"moduleResolution": "bundler"`, so copy the `tsconfig.json` of the starter.
- `agents/`: one file for each agent.

The command reads only the files at the top of `agents/`. It does not go into subfolders, so put helpers there, for example `agents/tools/`. At the top level, these files are not agents:

- `*.test.ts`: a test.
- `*-prompt.ts`: a prompt or other shared text of an agent.
- `*.d.ts`: types.

Each other `.ts` file at the top level must export an agent or a placeholder as its default. `./node_modules/.bin/agents check` loads them all and prints their ids. It fails on the first file that is not valid, and it names the file and the field.

## defineAgent

```ts
import { defineAgent, manual, schedule } from "@jrnxf/agents/define"
import { fetchPage, kv } from "@jrnxf/agents/tools"

export default defineAgent({
  id: "weekly-notes",
  description: "Reads my notes and plans the week",
  model: "claude-haiku-5-5",
  pool: "plan",
  triggers: [
    schedule({ cron: "0 8 * * 1", timeZone: "Europe/Berlin", catchUp: "6h" }),
    manual({ input: { label: "Focus of the week", required: false } }),
  ],
  tools: [fetchPage, kv.get, kv.set],
  policy: { "kv.set": "auto" },
  budget: { usdPerWeek: 1.25, atBudget: "queue" },
  limits: { maxTurns: 30 },
  title: ({ now }) => `Plan for ${now.toISOString().slice(0, 10)}`,
  prompt: ({ input }) => `Plan my week. Focus: ${String(input ?? "none")}.`,
})
```

`defineAgent` checks each field when the file loads. A wrong field stops the start with a message that names the agent and the field.

| Field | Required | What it does |
|---|---|---|
| `id` | yes | The name of the agent in the console, the URL and the store. Use kebab-case: lowercase letters and digits, with one `-` between groups. Never change it after the first run, because the run history and the store use it. |
| `description` | yes | One line that the console shows under the name. |
| `model` | yes | The Claude model id, for example `claude-haiku-5-5`. |
| `pool` | yes | Which credential pays: `"plan"` (your Claude plan, `CLAUDE_CODE_OAUTH_TOKEN`) or `"api"` (`ANTHROPIC_API_KEY`). |
| `budget` | yes | The plan pool takes `{ usdPerWeek, atBudget }`: dollars at API prices for each 7-day window. The API pool takes `{ usdPerMonth, atBudget }`. `atBudget: "ask"` stops a run at its next step and asks you. `atBudget: "queue"` makes new runs wait and sends you a notification. |
| `triggers` | yes | One or more of `schedule`, `webhook` and `manual`. See [Triggers](#triggers). |
| `tools` | yes | The tools that the model can call. The list can be empty. See [defineTool](#definetool) and [Built-in tools](#built-in-tools). |
| `policy` | no | For each tool name, `"auto"` (runs with no question) or `"ask"` (waits for your approval). The default is `"auto"` for a `read` tool and `"ask"` for a `write` tool. A name that is not in `tools` is an error. |
| `limits` | yes | `maxTurns`: the most turns of the model in one run. `maxMinutes`: the most minutes of a run, from 1 to 60. The default is 60. |
| `title` | yes | `({ now, input }) => string`. The title of a run in the run feed. It is made before the run starts. |
| `prompt` | yes | `({ now, input }) => string`. The first message to the model. `input` is the input of the trigger: the text of a manual start or the parsed body of a webhook. |
| `result` | no | A zod object schema of the final answer: `{ sentence, foldLabel?, url? }`. The run feed shows `sentence`. It folds passed runs that share a `foldLabel`. `url` is a link, such as a pull request. The root must be one `z.object`, not a union. |
| `workspace` | no | A sandbox for each run, with one repository cloned in it. See [Workspace](#workspace). |

### Triggers

- `schedule({ cron, timeZone, catchUp })`: a cron line with 5 fields, in an IANA time zone. If the service was down at a slot, a run still starts if the service is up again inside `catchUp` (for example `"30m"`, `"12h"` or `"1d"`). `catchUp` must be shorter than the shortest gap of the schedule.
- `manual({ input })`: a start by hand from the console. `input` is optional. It takes a `label` and `required`, and the start dialog shows one text field.
- `webhook({ input, signatureHeader, deliveryIdHeader })`: `POST /hooks/<id>` starts a run. The route checks an HMAC SHA-256 signature of the body with the secret in `WEBHOOK_SECRET_<ID>`, where `<ID>` is the id in upper case with `_` for `-`. `input` is an optional zod schema of the body. The headers default to `x-signature-256` and `x-delivery-id`. A second delivery with the same id starts no second run.

### Workspace

```ts
workspace: {
  repository: "example/project",
  egress: ["registry.npmjs.org"],
  limits: { memoryMb: 2048, commandSec: 300 },
}
```

With a `workspace`, each run gets its own Podman sandbox with the repository in it. The sandbox has no network, except an egress proxy to the host names in `egress`, on port 443. `image` defaults to `agents-sandbox:1`, which `./node_modules/.bin/agents sandbox build` makes. The `limits` are `memoryMb`, `cpus`, `pids`, `diskGb` and `commandSec`. Each has a default and a maximum, and `defineAgent` rejects a value over it. The tools `fs` and `shellRun` need a workspace. [Run it on your own server](host.md) lists what the machine must have for sandboxes.

## defineTool

```ts
import { z } from "zod"

import { defineTool, ToolError } from "@jrnxf/agents/define"

export const addNote = defineTool({
  name: "notes.add",
  description: "Add one note to the list of the week.",
  effect: "write",
  input: z.object({ text: z.string().trim().min(1).max(500) }),
  approval: ({ text }) => ({
    question: "Add this note?",
    effect: "Adds 1 note. Nothing else changes.",
    fields: [{ label: "Note", value: text }],
  }),
  handler: async ({ text }, { store }) => {
    const notes = (await store.get("notes"))?.value
    const list = Array.isArray(notes) ? notes : []
    if (list.length >= 100) throw new ToolError("The list is full.")
    await store.set("notes", [...list, text])
    return { count: list.length + 1 }
  },
})
```

| Field | Required | What it does |
|---|---|---|
| `name` | yes | `"server.tool"`, with one dot. Each part uses lowercase letters and digits, with one `-` or `_` between groups. Two tools of one agent must not share a name. |
| `description` | yes | What the tool does. The model reads it. |
| `effect` | yes | `"read"` or `"write"`. It sets the default policy. A `write` tool asks for approval unless the agent sets it to `"auto"`. |
| `input` | yes | A zod schema. The platform parses the input with it before the handler runs. A tool that asks for approval needs a `z.object`, because the platform adds a required `reason` field. The model fills it, and the approval card shows it. |
| `handler` | yes | `(input, context) => result`. `context` holds `run` (`id`, `number`), `agent` (`id`), `toolCall` (`id`), `store`, `sandbox` (with a workspace only) and `signal`. |
| `approval` | no | `(input) => ({ question, effect, fields, body? })`. What the approval card shows. Without it, the card asks "Allow `<name>`?", shows the description, and shows one field for each top-level input field. |
| `reconcile` | no | For a `write` tool. After a crash, a call can have a start and no result. `reconcile` checks if that call took effect. It returns the result of that call, or `null` when the call did not take effect. When it cannot tell, it throws, and the platform asks you if the call runs again. A `write` tool with no `reconcile` always asks you. Throw `ReconcileError` for a failure that would also fail the handler: the call then fails with no question. |
| `returnErrors` | no | `true` sends each error of the handler to the model as a tool result, and the run goes on. The default is `false`: the step fails. |
| `needsSandbox` | no | `true` for a tool that uses `context.sandbox`. Only an agent with a `workspace` can take it. |

A handler throws `ToolError` for a failure that the model can fix, such as a bad value. The model gets the message, and the run goes on. This is true for each value of `returnErrors`.

## Built-in tools

`@jrnxf/agents/tools` exports these tools:

- `fetchPage` (`web.fetch`): reads one public web page. It never reaches a private, loopback or link-local address. `createFetchTool` makes one with other limits. `createGuardedFetch` gives the same address guard to a tool of your own.
- `kv.get` and `kv.set`: read and write the store of the agent.
- `fs` (`fs.read`, `fs.search`, `fs.write`, `fs.edit`) and `shellRun` (`shell.run`): work in the sandbox of the run. They need a `workspace`.
- `prOpen` (`pr.open`): opens a pull request with the commits of the workspace. The model gives the title and the body. The service makes the branch, with one commit of all the changes, through the GitHub App. It never pushes with git and never moves a branch that exists. It needs a `workspace` and the GitHub App (`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`). It refuses a closing keyword (such as `fixes #12`) in the title or the body. The one commit has the title as its message, so the messages of the workspace commits never reach GitHub.

A tool of your own reads GitHub with `githubReader()`. It gives the reads of the GitHub App, or `undefined` when the App is not set up. Its one call, `request(repo, path, { permission })`, sends a GET with a token that has one read permission for that one repository. It cannot write and gives out no token. The built-in GitHub tools use the same reader, so all share one token cache. Set `requires: github.suite.requires` on your tool, so an agent with no App setup does not start. In a test, pass a fake reader to your tool, as `createGitHubTools({ client })` does for the built-in ones.

## The store

Each agent has a key-value store in Postgres. It keeps its keys from one run to the next. A value is any JSON value. A tool reads and writes it through `context.store`:

- `await store.get(key)` gives `{ key, value, updatedAt }`, or `null`.
- `await store.set(key, value)` writes the value.

A tool can reach only the store of its own agent. The model reaches the store through `kv.get` and `kv.set`. You reach it in the console (the Store tab of the agent) or with the command:

```sh
./node_modules/.bin/agents store list weekly-notes
./node_modules/.bin/agents store get weekly-notes notes
./node_modules/.bin/agents store set weekly-notes notes '["Call the bank"]'
```

## Mail

`@jrnxf/agents/mail` helps a tool of your own send a mail. The app sends no mail itself.

- `mailConfig()` reads `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` and `MAIL_TO`. It gives `undefined` when one is missing.
- `AgentMail` and `MailHeading` are the shared mail frame, as React Email components. `agentMailText` gives the text part of the same frame.
- `renderMailHtml(element)` renders the HTML part.
- `publicOrigin()` and `runLink(origin, runId)` make the link to a run.

The app does not send the mail, so your project picks its SMTP library. [examples/daily-digest](../examples/daily-digest/agents/tools/mail.ts) uses `nodemailer` and fixes the recipient in the config, so the model cannot pick another address.

## definePlaceholder

```ts
import { definePlaceholder } from "@jrnxf/agents/define"

export default definePlaceholder({
  id: "inbox-triage",
  description: "Sorts the inbox each hour",
  order: 2,
})
```

A placeholder is an agent that you plan and have not written yet. The console lists it after the agents, sorted by `order`, and marks it "Not set up yet". Its page names its file and its place in the build order. It has no runs and no triggers. Replace its default export with a `defineAgent` when the agent is ready, and keep the `id`.

## Tests

`@jrnxf/agents/testing` has two levels of test. The first runs one tool as the platform runs it, with no model and no service:

- `createToolCaller({ ledger, run, agent, store })` gives a function that runs one prepared call through the ledger, as a real run does. Without `store`, the caller uses a store in memory.
- `prepareCall(agent, tool, callId, input)` checks the input against the schema that the model sees for that agent. It gives `{ call }`, or `{ error }` with the text the model would get.
- `memoryLedger()` is a ledger in memory.
- `memoryStore()` (from `@jrnxf/agents/tools`) is a store in memory, for a test that reads the store after a call.
- `startSmtpServer()`, `smtpTestAuth` and `decodedMail` give a local SMTP server for a test of a mail tool.
- `startPostgres()` starts a throwaway PostgreSQL 17. It needs `initdb` and `pg_ctl` on `PATH`, or their folder in `PG_BIN`. Give the hook `POSTGRES_START_TIMEOUT_MS`.

The second runs a whole agent. `startTestPlatform({ postgres, agents, model })` starts the platform on a new empty database of a cluster from `startPostgres()`. The trigger code, the executor, the ledger and the store are real. Only the model is a script:

```ts
const platform = await startTestPlatform({
  postgres,
  agents: [agent],
  // The script calls the tools of the agent and gives the final answer.
  // weekly-notes has no `result`, so the answer is a text.
  model: async ({ call }) => {
    const notes = await call("kv.get", { key: "notes" })
    return `Read ${JSON.stringify(notes)}`
  },
})
// Monday 08:00 in Berlin, a slot of the schedule of weekly-notes.
const { outcome, run } = await platform.runSlot(agent.id, "2026-11-30T07:00:00Z")
expect(outcome).toBe("started")
expect(run?.state).toBe("succeeded")
await platform.close()
```

- `model` gets `{ agent, run, prompt, call, say }`. `call(tool, input)` runs one tool through the ledger and gives its result. It throws for a tool that asks for approval, because a script cannot give one. The script returns an object for an agent with a `result`, or a text. An answer that the JSON Schema of `result` rejects fails the run with `error_max_structured_output_retries`, as a real run does. A `.refine` of zod is not in the JSON Schema, so an answer that only a refine rejects ends as in production: the run succeeds, and its result sentence is the first line of the text beside the answer. That text is what the script passed to `say(text)`, or the answer as JSON text when it said nothing, as the CLI gives it. A throw fails the run too.
- `runSlot(agentId, at, index?)` fires one slot of a schedule and waits for the run. The run sees `at` as its time. A second call with the same slot gives `"duplicate"` and no run.
- `start(agentId, input?)` starts a run by hand and waits for its end. It throws, as the console does, for an agent with no `manual` trigger or an input that does not fit it.
- `store(agentId)` reads and writes the store of an agent, for example to set its config before a run.
- `close()` stops a run that is still live, as at a deploy, and drops the database. Call it in a `finally` block or in `afterEach`.
- At the time limit of the agent, the run fails as in production. Each later `call` of the script throws.

`agents/hello.test.ts` of the starter tests one tool. `agents/daily-digest.test.ts` of the daily digest runs the whole agent from a schedule slot, with a local feed server and a local SMTP server.

Run the tests with `bun test`. Run `./node_modules/.bin/agents check` in CI too, so a broken agent file fails before a deploy. The workflow of the starter does both.
