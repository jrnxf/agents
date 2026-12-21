# Spec: more drivers

Status: a draft for the owner. Section 6 holds the picks that the owner can change. Section 7 holds the questions that the owner must settle. No issue files exist yet.
Date: 2026-12-21.

This spec adds a Codex driver and one generic ACP driver beside the Claude driver of [the runner](../runner/spec.md). It also gives the lists of models and efforts, the plan limits of a subscription, the question of the agent for Codex and ACP, and the agent's plan of Codex. It builds on [the thread protocol](../thread-protocol/spec.md), [the runner](../runner/spec.md), [the desktop shell](../desktop-shell/spec.md) and [the screens of a thread](../thread-screens/spec.md). Each of those specs names this spec as the owner of these parts.

Everything runs on one Mac, through the runner. This spec needs no hub and no sign-in of the app.

## 1. Objective

Decision [0013](../../decisions/0013-product-scope.md), item 1, says: "Claude and Codex are full drivers. One generic ACP driver covers the others." Each driver runs the provider's own CLI with the sign-in that the CLI holds. The app never reads a token.

The spec is a success when all of these are true:

1. The owner can start a Codex thread on the Mac, and it does what a Claude thread does: send, queue, steer, stop, resume after a restart, approvals, the question card and the agent's plan.
2. The owner can add an ACP agent (for example Gemini CLI) and start a thread with it: send, queue, stop, approvals and the agent's plan.
3. The new thread screen and the composer list the models, the efforts and the modes of each provider, from the runner, before a thread exists.
4. The app shows the 5-hour and the weekly windows of the Claude and the Codex plans of the Mac, with no hub.
5. Each driver passes `driverContract` (`runner/drivers/contract.ts`).
6. Each kind of Codex and ACP output maps to an event of the protocol, or it is in the list of what the drivers skip (section 5.4).

## 2. Facts

### 2.1 The code and the wire

| Fact | Where |
|---|---|
| A driver has `modes`, `models`, `start`, `resume`, `steer` and `stop`. `stop` resolves only after the turn ended and the agent process is gone | `runner/queue/types.ts` (`Driver`) |
| A driver reports through a sink: `event`, `live`, `ended`, `approval`, `question`, `saved`, `process`, `exited` | `runner/queue/types.ts` (`DriverSink`) |
| The contract test plays five scenarios: `answer`, `tool-held`, `silent`, `resume`, `approval`. A steer during a tool call must join the running turn | `runner/drivers/contract.ts` |
| `runner/main.ts` (`makeDriver`) makes a Claude driver for each thread. It reads no provider | `runner/main.ts` |
| The thread host keeps two settings: `model` and `permissionMode`. It gives two session options with those ids. It has no effort option | `runner/thread/host.ts` (`ThreadSettings`, `state`) |
| The Claude driver takes an effort (`ClaudeThreadOptions.effort`) and sends it on each query. The thread host never sets it | `runner/drivers/claude/driver.ts` |
| The Claude models of the driver are a hand list: Default (`""`), Opus 5.5, Fable 5.2, Sonnet 5.5, Haiku 5.5. The SDK call `supportedModels()` works only on a running query | `runner/drivers/claude/choices.ts` |
| `thread.create` holds `runner`, `place`, `provider`, `model`, `permissionMode` and `message`. It has no effort | `chat/protocol/commands.ts` |
| `GET /v1/info` gives the kind, the id, the name and the protocol versions of the source. It lists no providers and no models | `chat/protocol/version.ts`, `runner/server/server.ts` |
| The client has one fixed provider list with Claude only | `chat/client/providers.ts` (`PROVIDERS`) |
| A question item has a `question`, a `header`, 2 to 4 `options` and `multiSelect`. An event holds 1 to 4 items | `chat/protocol/schema.ts` lines 410 to 489 |
| A reply to one question is `{labels}`, `{text}` or `{skipped:true}` | `chat/protocol/schema.ts` (`questionReplySchema`) |
| An approval may carry `options`, each `{id, label, kind}`. The kind is `allow_once`, `allow_always`, `reject_once` or `reject_always` | `chat/protocol/events.ts` (`ApprovalEvent`) |
| `rate_limit.sample` holds `window` (a free string or null), `utilization` from 0 to 1, `resetsAt` in unix seconds, and `status` | `chat/protocol/events.ts`, `chat/protocol/schema.ts` line 298 |
| The mapper writes one `rate_limit.sample` for each window of the Claude stream | `chat/server/mapper.ts` (`onRateLimit`) |
| `tool.output` is a live delta for the output of a tool. "No runner sends it now" | `chat/protocol/events.ts` |
| Protocol rule 7: an added event type or an added optional field keeps the version. A reader skips a type it does not know | Thread protocol spec section 4 |
| The host of the agents service serves `GET /api/usage` from the samples of its runs. It does not use the experimental usage call of the SDK: a check saw an old copy for up to 2.5m and a reduced answer 2 times | `platform/http/routes/usage.ts`, `platform/budget/samples.ts` |
| The quota bar of the Workspace row reads `GET /api/usage` of the host. With no hub, the bar does not show | Desktop shell spec section 5.12 |
| The agent's plan reads the last `TodoWrite`, or the tasks of `TaskCreate` and `TaskUpdate`. It shows above the composer as "Agent's plan · 3 of 7" | Thread screens spec section 5.5, `chat/client/outline.ts` (`taskList`) |
| The composer has a mode pick and a model pick, from the session options. It has no effort pick | Thread screens spec section 5.6 |

### 2.2 Codex

Codex CLI 0.167.1 is on this Mac. The latest on npm is 0.179.0 (2026-12-17). The facts below come from the generated TypeScript bindings and the JSON schema of the CLI (`codex app-server generate-ts`), from the Codex source through Context7, and from a probe of the local CLI. The probe read only: `initialize`, `model/list`, `account/read` and `account/rateLimits/read`.

| Fact | Source |
|---|---|
| Codex has three ways in. `codex exec --json` prints events of one turn. The TS SDK `@openai/codex-sdk` runs `codex exec --experimental-json`, with `resume <threadId>` for a later turn. `codex app-server` is JSON-RPC over stdio (or a unix or ws socket with `--listen`) | `codex --help`, the SDK source |
| The help of the CLI marks `app-server` as "[experimental]" | `codex --help` |
| The TS SDK takes the approval policy as an option only. It has no call to answer an approval, no steer, no model list and no rate limits | `@openai/codex-sdk` 0.179.0 source |
| app-server has `thread/start`, `thread/resume`, `turn/start`, `turn/steer` (it needs `expectedTurnId`), `turn/interrupt`, `model/list`, `account/read` and `account/rateLimits/read` | Generated bindings |
| app-server asks the client through server requests: `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, `item/tool/requestUserInput` (marked experimental) and `mcpServer/elicitation/request` | Generated bindings |
| The answer to a command approval is `accept`, `acceptForSession`, `acceptWithExecpolicyAmendment`, `applyNetworkPolicyAmendment`, `decline` or `cancel`. The answer to a file change approval is `accept`, `acceptForSession`, `decline` or `cancel` | Generated bindings |
| A turn ends with `turn/completed`, whose status is `completed`, `interrupted` or `failed` (with an error) | Generated bindings |
| Items start and end with `item/started` and `item/completed`. Deltas stream in `item/agentMessage/delta`, `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`, `item/commandExecution/outputDelta` and `item/fileChange/outputDelta` | Generated bindings |
| The kinds of item: `userMessage`, `agentMessage`, `reasoning`, `plan`, `commandExecution`, `fileChange`, `mcpToolCall`, `dynamicToolCall`, `webSearch`, `imageView`, `imageGeneration`, `contextCompaction`, `collabAgentToolCall`, `enteredReviewMode`, `exitedReviewMode` and a few more | Generated bindings (`ThreadItem`) |
| A `fileChange` item holds a list of changes, each `{path, kind, diff}`. The kind is `add`, `delete` or `update` (with an optional move path) | Generated bindings |
| `turn/plan/updated` gives `{explanation, plan}`. Each step is `{step, status}`, and the status is `pending`, `inProgress` or `completed` | Generated bindings |
| `thread/tokenUsage/updated` gives the total and the last token use, and `modelContextWindow` | Generated bindings |
| A question from `item/tool/requestUserInput` holds `id`, `header`, `question`, `isOther`, `isSecret` and `options` (each `{label, description}`, or null). The answer is `{answers: {[id]: {answers: string[]}}}` | Generated bindings |
| The tool `request_user_input` asks at most 3 questions with 2 to 3 options each. Plan mode always has it. Default mode has it only behind the feature flag `DefaultModeRequestUserInput` | Codex source, through Context7 |
| The built-in approval presets are `read-only` ("Read Only": read-only sandbox, `on-request`), `auto` ("Default": workspace-write sandbox, `on-request`) and `full-access` ("Full Access": no sandbox, `never`) | `codex-rs/utils/approval-presets/src/lib.rs`, through Context7 |
| `model/list` on this Mac gave 9 models. The default is `gpt-6.3-astra`. Each model gives its efforts (here `low`, `medium`, `high`, `xhigh`, `max`, `ultra`; the Luna models have no `ultra`), a default effort, `hidden` and `isDefault` | Local probe |
| `account/rateLimits/read` gave a primary window of 300 minutes (5h) and a secondary window of 10080 minutes (7d). Each window gives `usedPercent`, `windowDurationMins` and `resetsAt` in unix seconds. `account/rateLimits/updated` pushes a change | Local probe, generated bindings |
| `account/read` gives the account kind: `apiKey`, `chatgpt`, `amazonBedrock` or `gcp`, and `requiresOpenaiAuth` | Generated bindings, local probe |
| One app-server process took 157ms to answer `initialize` cold and 21ms warm. `model/list` took 22ms warm. The process held about 101 MB after `initialize` | Local probe |

### 2.3 ACP

The facts come from the ACP docs and schema through Context7, and from the registry file.

| Fact | Source |
|---|---|
| ACP v1 is stable. The client calls `initialize` (with `protocolVersion: 1` and its capabilities), `session/new`, `session/load` (only when the agent says `loadSession`), `session/prompt` and `session/cancel` | ACP docs |
| `session/prompt` answers with a stop reason: `end_turn`, `max_tokens`, `max_turn_requests`, `refusal` or `cancelled`. After `session/cancel`, the prompt must answer `cancelled` | ACP docs |
| The agent streams `session/update`: message chunks, thought chunks, `tool_call`, `tool_call_update`, `plan`, `available_commands_update`, `current_mode_update` and `config_option_update` | ACP docs |
| `session/request_permission` offers options `{optionId, name, kind}`. The kind is `allow_once`, `allow_always`, `reject_once` or `reject_always`. The answer is `selected` with an option id, or `cancelled` | ACP docs |
| A plan update holds entries `{content, priority, status}`. Each update replaces the whole plan. The status is `pending`, `in_progress`, `completed` or `cancelled` | ACP docs |
| v1 has session modes (`session/set_mode`) and config options (`session/set_config_option`, with the categories `mode`, `model`, `model_config`, `speed` and `thought_level`) | ACP docs |
| v1 has no message into a running prompt | ACP docs |
| v2 is a preview. It drops the modes for config options and adds `elicitation/create` (a form with a JSON Schema, or a URL). In v1, elicitation is only a request for discussion | ACP docs |
| The TS library is `@agentclientprotocol/sdk` 2.15.0 | npm |
| The ACP registry lists 46 agents. An entry gives binary archives for each OS, or an `npx` or `uvx` package. Examples: Gemini CLI, Goose, Cursor, GitHub Copilot CLI, OpenCode, and adapters for Claude Code and Codex | `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json` |
| Gemini CLI runs as an ACP agent with `gemini --acp` | Gemini CLI docs |

### 2.4 Claude

| Fact | Source |
|---|---|
| The stream gives `SDKRateLimitInfo`: `status` (`allowed`, `allowed_warning`, `rejected`), `resetsAt`, `rateLimitType` (`five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, `seven_day_overage_included`, `overage`) and `utilization` | Agent SDK 0.3.332 `sdk.d.ts` |
| `Query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()` gives the `/usage` data: limits of kind `session`, `weekly_all` and `weekly_scoped`, each with a percent from 0 to 100 and a reset time. It gives null for an API key | Agent SDK 0.3.332 `sdk.d.ts` |
| `Query.supportedModels()` gives each model with `supportsEffort` and `supportedEffortLevels`. The effort levels are `low`, `medium`, `high`, `xhigh` and `max` | Agent SDK 0.3.332 `sdk.d.ts` (`EffortLevel`) |
| The stored samples of the host (123 runs) hold only the `seven_day` and the overage windows, with no `five_hour` | A check of the host data. The Mac with a claude.ai sign-in is not measured |

### 2.5 The products

The spec checked T3 Code, Zed, Claude Code and Codex CLI.

| Product | What it does | Source |
|---|---|---|
| T3 Code | Runs Codex through `codex app-server` (its package `effect-codex-app-server`). Lists the Codex models with `model/list`. Reads the Codex limits from the app-server | T3 Code source |
| T3 Code | Reads the Claude limits from the experimental usage call and from the rate limit events of the stream. Labels `five_hour` "Session" and `seven_day` "Weekly" | T3 Code source (`claudeUsageLimits.ts`) |
| T3 Code | Settings → Providers → Add provider: an agent of the ACP registry, or a "Local ACP command" (an executable, literal args, a display name). Asks for ACP v2 and falls back to v1. Takes the models from the agent | T3 Code source |
| Zed | `agent_servers` in its settings take a custom agent `{command, args, env}` or a registry agent. It also keeps a default mode and default config options for each agent | Zed docs |
| The Codex Python SDK | Runs `codex app-server`, not `codex exec` | Codex source |
| Claude Code | `/usage` shows the session (5h) and weekly windows | Agent SDK `/usage` data above |

## 3. Terms

- **Provider**: a kind of agent that a driver runs: `claude`, `codex`, or one ACP agent that the owner added.
- **Driver**: the code of the runner that runs one provider (runner spec section 5.3).
- **ACP agent**: a program that speaks ACP over stdio. The owner adds it by its command.
- **Effort**: how hard the model thinks. Claude names it effort. Codex names it reasoning effort.
- **Plan limit**: a usage window of a subscription, for example the 5-hour window or the weekly window.
- **Agent's plan**: the to-do list of the agent (thread screens spec section 5.5). It is not the plan limit and not the Plan mode.

## 4. Rules

1. A driver runs the provider's own CLI with the sign-in that the CLI holds. The app and the runner never read a token, and never start a sign-in. A driver that finds no sign-in fails the turn with a line that names the command to run (for example "Run `codex login` in a terminal.").
2. A thread runs in the provider's own modes (runner rule 5). The runner adds no rules of its own.
3. Each driver passes `driverContract`. A rule of the contract that a provider cannot keep is a change to the contract in this spec, with its reason (section 5.6).
4. A driver reads the output of its provider with loose schemas. It skips an item it does not know, and it logs the skip one time per kind for each process.
5. A driver maps to the events that exist where it can. A new event type comes only when no event fits.
6. A driver never stores a secret answer.

## 5. Design

### 5.1 The parts

| Part | Where | What it does |
|---|---|---|
| The Codex driver | `runner/drivers/codex/` | Runs `codex app-server` for each turn. Maps its items to events. Answers its approvals and questions |
| The ACP driver | `runner/drivers/acp/` | Runs the command of one ACP agent. Maps its updates to events |
| The provider list | `runner/providers/` | Knows each provider, if it is ready, its models, efforts and modes. Serves `GET /v1/providers` |
| The limits | `runner/limits/` | Keeps the latest plan limits of each provider. Serves `GET /v1/limits` |
| The protocol | `chat/protocol/` | The `effort` field, the `plan` event, the `limits` and `providers` shapes, the question changes |
| The client | `chat/client/providers.ts` | Reads the providers from the source, not from a fixed list |

### 5.2 The Codex driver

The driver runs `codex app-server` over stdio, one process for each turn, in its own process group (question 7.1 picks the transport). It uses the generated TS bindings of the CLI as the source of its loose zod schemas.

A turn:

1. Spawn `codex app-server` in the place of the thread. Report the pid with `sink.process`.
2. Send `initialize`. Check the version of the CLI against the lowest version that the driver supports. Too old: fail the turn with "Update Codex CLI to <version> or later."
3. Send `account/read`. No account and `requiresOpenaiAuth`: fail the turn with "Run `codex login` in a terminal."
4. Send `thread/start` for the first turn, or `thread/resume` with the saved Codex thread id. Pass the model, the effort, the sandbox and the approval policy of the mode, and the folder.
5. Call `sink.saved` with the Codex thread id, before the end of the turn.
6. Send `turn/start` with the message. Map each notification (section 5.4). Answer each server request (section 5.5).
7. At `turn/completed`, end the turn with one `result` through `sink.ended`. Then close stdin, wait for the exit, and call `sink.exited`.

A steer sends `turn/steer` with the id of the running Codex turn, so the steer joins the turn. A stop sends `turn/interrupt`, waits for `turn/completed` with status `interrupted`, and then ends the process. A stop with no answer in 5s kills the process group. In each case `stop` resolves after the exit, as the contract asks.

A resume after a restart of the runner sends `thread/resume` and then `turn/start` with the text of the runner (runner spec section 5.5).

The modes are the three presets of Codex:

| Value | Label | Sandbox | Approval policy |
|---|---|---|---|
| `read-only` | Read Only | `read-only` | `on-request` |
| `auto` | Default | `workspace-write` | `on-request` |
| `full-access` | Full Access | `danger-full-access` | `never` |

The default is `auto`, the default of Codex CLI (runner spec section 5.3). The Plan mode of Codex (`collaborationMode`) is not in the stable bindings, so the first build leaves it out (section 6, item 5).

The models and the efforts come from `model/list` (section 5.7). The driver leaves out a model with `hidden: true`.

### 5.3 The ACP driver

The driver runs the command of one ACP agent through `@agentclientprotocol/sdk`. It supports this part of ACP v1 first (section 6, item 6):

- `initialize` with `protocolVersion: 1`. The client says no `fs` and no `terminal`, so the agent uses its own tools for files and shells.
- `session/new` for the first turn. `session/load` for a later process, only when the agent says `loadSession`. `session/prompt` and `session/cancel`.
- Each kind of `session/update` in section 5.4.
- `session/request_permission`.
- `session/set_mode` and `session/set_config_option`, for the mode and the model picks.

A turn:

1. Start the agent process for the thread if none runs. Report the pid with `sink.process`. Send `initialize`.
2. On a new process, send `session/load` with the saved session id when the agent can load. Else send `session/new`. Call `sink.saved` with the session id.
3. An agent that answers with an auth error fails the turn with the auth method text of the agent, for example "Run `gemini` in a terminal to sign in."
4. Send `session/prompt`. Map each update. At the answer, end the turn with one `result`.

The process stays while the thread has turns, and ends 10m after the last turn ends. A restart of the runner ends it. So a thread with an agent that cannot load a session keeps its context only while the process lives. Section 5.6 gives the change to the contract.

A stop sends `session/cancel` and waits for the prompt to answer `cancelled`. A stop with no answer in 5s ends the process group. ACP v1 has no message into a running prompt, so `steer` rejects, and the session frame gives `can.send.whileBusy: "queue"` as it does now.

A stop reason maps to the result: `end_turn` is `success`. `cancelled` is `error` with the stop of the owner. `max_tokens`, `max_turn_requests` and `refusal` are `error` with that reason as the subtype.

### 5.4 The map to the events

The map of Codex:

| Codex | Event |
|---|---|
| `item/agentMessage/delta` | `text.delta` live, then the text of a model step at `item/completed` |
| `item/reasoning/summaryTextDelta` | `thinking.delta` live, then a thinking step at `item/completed` |
| `item/reasoning/textDelta` | Skipped. The summary is the text that Codex shows the user |
| `commandExecution` | A tool step named `Bash` with the command as input. `item/commandExecution/outputDelta` goes out as `command.delta` live. `item/completed` gives `tool.result` with the output and the exit code |
| `fileChange` | A tool step named `Edit` (one path) or `MultiEdit` (more), with the list of `{path, kind, diff}` as input. `item/completed` gives `tool.result` |
| `mcpToolCall`, `dynamicToolCall` | A tool step with the server and tool name, its input and its result |
| `webSearch` | A tool step named `WebSearch` with the query |
| `plan` (the item), `turn/plan/updated` | The `plan` event (question 7.5) |
| `thread/tokenUsage/updated` | `step.usage` of the last model step, and the context window |
| `account/rateLimits/updated` | `rate_limit.sample` for each window (section 5.8) |
| `turn/completed` | The one `result` through `sink.ended`. `totalCostUsd` is null for a ChatGPT sign-in |
| `contextCompaction`, `imageView`, `imageGeneration`, `collabAgentToolCall`, review mode items, `turn/diff/updated` | Skipped in the first build, with the log line of rule 4 |

The map of ACP:

| ACP | Event |
|---|---|
| `agent_message_chunk` | `text.delta` live, then the text of a model step when the next kind of update comes |
| `agent_thought_chunk` | `thinking.delta` live, then a thinking step |
| `tool_call` | `step.start` of a tool step. The ACP `kind` (`read`, `edit`, `execute`, `search`, `fetch`, `think` and more) and the title give the name and the input |
| `tool_call_update` | `tool.output` live for new content. `tool.result` at status `completed` or `failed` |
| `plan` | The `plan` event (question 7.5) |
| `current_mode_update`, `config_option_update` | `thread.update` of the mode or the model, when it differs from the setting |
| `available_commands_update`, `user_message_chunk` | Skipped |
| `PromptResponse.usage`, when it is there | `step.usage` |

### 5.5 Approvals and questions

A Codex command approval and a Codex file change approval each become one `approval` with `options`:

| Option | Kind | Codex answer |
|---|---|---|
| Allow | `allow_once` | `accept` |
| Allow for this session | `allow_always` | `acceptForSession` |
| Deny | `reject_once` | `decline` |

The question of the approval is the reason that Codex gives, or "Codex wants to run `<command>`." The effect is the folder and the command, or the list of files with their change kinds. The card offers no `cancel`: the stop button does that. The driver answers `item/permissions/requestApproval` and `mcpServer/elicitation/request` with a decline in the first build, and writes a line that says so.

An ACP permission request becomes one `approval` whose `options` are the options of the agent, one to one. Their kinds are the same four kinds. A stop answers `cancelled`.

A Codex question (`item/tool/requestUserInput`) becomes one `question` event:

- Each Codex question is one item. The header, the question and the options map by name. `multiSelect` is false.
- The answer of a label becomes `answers: [label]`. A `{text}` answer becomes `answers: [text]`. A skip becomes an empty list.
- The order of the items keeps the link to the Codex ids, so the event needs no id (question 7.6).
- A secret question (`isSecret`) never reaches the event. The driver answers it with an empty list and writes the line "Codex asked for a secret. Type it in Codex CLI, not here."
- A question with no options does not fit the event of protocol version 1. Question 7.6 decides it.

ACP v1 has no question. An agent that asks through a permission request with its own option names still works, because the card shows the names of the options.

### 5.6 The change to the contract

`stop` resolves only after the agent process is gone (runner spec section 5.3). The Codex driver keeps this rule. The ACP driver keeps one process for each thread, so its `stop` resolves when the prompt answered `cancelled` and no prompt runs. The rule protects the host from a second process that resumes the same session. An ACP process belongs to one driver of one thread, so the host cannot start a second one beside it.

`driverContract` gets one option: `processPerTurn` (true by default). With false, the stop cases check that no prompt runs after `stop`, in place of the `exited` call. The steer case runs only for a driver that can steer.

### 5.7 The lists of models, efforts and modes

The runner serves `GET /v1/providers` (question 7.3 picks the shape). For each provider:

```ts
type ProviderInfo = {
  id: string            // "claude", "codex", or the id of an ACP agent
  label: string         // "Claude", "Codex", "Gemini CLI"
  kind: "claude" | "codex" | "acp"
  ready: boolean        // installed and signed in
  reason?: string       // why it is not ready: "Run `codex login` in a terminal."
  models: { value: string; label: string; efforts: string[]; defaultEffort?: string }[]
  defaultModel: string
  modes: { value: string; label: string }[]
  defaultMode: string
}
```

- **Claude.** The models are the hand list of `choices.ts`, each with the efforts `low`, `medium`, `high`, `xhigh` and `max`. The runner checks that the `claude` CLI exists. It does not start a query to call `supportedModels()`, because a query costs a turn.
- **Codex.** The runner starts `codex app-server`, calls `initialize`, `account/read` and `model/list`, and ends the process. It keeps the answer for 10m and reads it again when a Codex turn starts. The measured cost is 21ms warm and about 101 MB for the short life of the process.
- **ACP.** The models and the modes come from the last session of the agent (its `modes` and its config options of the category `model`). Before the first session, the list holds only "Default".

`thread.create` gets an optional `effort`. The session frame gets an `effort` option with the efforts of the current model, when the list is not empty. `option.set` with the id `effort` writes `thread.update` with the new effort. Each is an added optional field, so the protocol keeps version 1 (rule 7).

The new thread screen reads the providers when it opens, and keeps the last answer. A provider that is not ready shows its line under the pick, and the start button stays off for it. The composer shows the effort pick beside the model pick, in the same row (thread screens spec section 5.6). Each model has its own efforts, so the pick sits next to the model. This spec did not check where other products put it.

### 5.8 The plan limits

The runner keeps the latest plan limits of each provider in memory, and serves them at `GET /v1/limits` (question 7.4):

```ts
type PlanLimits = {
  provider: string
  windows: {
    window: "five_hour" | "seven_day" | string
    label: string        // "5h" or "Week"
    utilization: number  // 0 to 1
    resetsAt: number     // unix seconds
    status: "allowed" | "allowed_warning" | "rejected"
  }[]
  at: number             // unix seconds of the last reading
}
```

- **Codex.** The runner reads `account/rateLimits/read` with the provider list (section 5.7), and each Codex turn pushes `account/rateLimits/updated`. The primary window of 300 minutes is `five_hour`. The secondary window of 10080 minutes is `seven_day`. `usedPercent` divided by 100 is the utilization.
- **Claude.** Each Claude turn gives its windows in the stream, and the runner keeps them. With no turn since the start of the runner, the runner has no Claude limits. The runner does not call the experimental usage call, for the reason in section 2.1.
- **ACP.** ACP has no plan limits. The provider gives no windows.

Each Codex turn also writes `rate_limit.sample` into the thread log, as Claude turns do now. So the limit line of a thread works for both.

Where the app shows them:

- The quota bar of the Workspace row (desktop shell spec section 5.12) reads `GET /v1/limits` when no hub is there. It shows the weekly window of the provider with the highest use, for example "Codex 41% of week".
- "Usage" of the Workspace screens shows a "This Mac" section, with each window of each provider and its reset time ("Resets in 3h").
- The composer shows a line only at 90% or more, or when a window is `rejected`: "Codex: 5h limit reached. Resets in 42m." Thread screens spec section 6.3, item 4, set this rule.

### 5.9 The agent's plan

The agent's plan above the composer (thread screens spec section 5.5) reads the last `plan` event of the thread, when one exists, and else the Claude task tools as now. Question 7.5 picks the event.

- A Codex plan step maps `pending` to `pending`, `inProgress` to `in_progress` and `completed` to `completed`. The `explanation` is the note under the title.
- An ACP plan entry maps by status. `cancelled` shows struck out. The priority is not shown.

### 5.10 The settings of ACP agents

The owner adds an ACP agent in Settings → Providers → Add agent (question 7.2). The form has a name, a command, its arguments and its environment. The runner stores the list and checks each command at start: it runs `initialize` and keeps the answer. A failed check shows the error under the agent. The runner never downloads an agent.

## 6. Decisions

Each item is a reversible pick of the spec writer. The owner may change it.

1. **The Codex approval options are Allow, Allow for this session and Deny.** They map to `accept`, `acceptForSession` and `decline`, the three answers that both Codex approval kinds share. `cancel` is left out, because the stop button does the same. The two amendment answers change the Codex rules on disk, so they are left out too.
2. **An ACP permission request maps its options one to one.** The four ACP kinds are the four kinds of the protocol, so no map is needed.
3. **No sign-in in the app.** A driver with no sign-in fails the turn with the command to run. Decision 0013 says the app never reads a token, and a sign-in flow in the app would hold one.
4. **The cost of a subscription turn is null.** Codex gives no dollars. The protocol already lets `totalCostUsd` be null. The tokens come from `thread/tokenUsage/updated`.
5. **No Codex Plan mode in the first build.** `collaborationMode` is not in the stable bindings of `turn/start`. The three presets are in the stable bindings.
6. **ACP v1 first, and the part in section 5.3.** v2 is a preview. T3 Code asks for v2 and falls back to v1, so v1 is the floor that each agent speaks.
7. **The ACP client offers no `fs` and no `terminal`.** The agent uses its own tools, as it does in a terminal, and the runner does not grow a file system API.
8. **One ACP process for each thread, ended 10m after the last turn.** An agent that cannot load a session loses its context in a new process, so the process must live across turns. The 10m is not measured: it is a guess that the owner can change.
9. **Codex output of a command goes out as `command.delta`.** The event exists for live shell output, so no new delta is needed.
10. **The Codex provider list is kept for 10m.** A model list that changes in a day does not need a faster check, and a Codex turn reads it again.
11. **The quota bar shows the weekly window of the provider with the highest use.** The bar has room for one number. The weekly window stops work for longer than the 5-hour window.
12. **The composer warns at 90%.** The thread screens spec set "near the prompt only when it is close". The thread screens spec used 80% for the phone home list. A line in the composer takes the room of the conversation, so it starts later. No source gives a number.

## 7. Questions

Each question here is costly to change: a wire shape, a stored format, a dependency or a security boundary. Each one is open: the owner picks. The first option is the pick of the spec writer. The same questions are on the owner's question page for this spec.

### 7.1. How does the Codex driver talk to Codex? Open: the owner picks.

| Option | For | Against |
|---|---|---|
| **(a) `codex app-server` over stdio, one process for each turn. Pick** | It has steer, approvals with answers, questions, the model list and the limits. T3 Code and the Codex Python SDK use it. One process for each turn keeps the stop rule of the contract. Start: 21ms warm | The CLI marks it "[experimental]". The schema of the owner's CLI can drift: this Mac has 0.167.1, npm has 0.179.0 |
| (b) The TS SDK `@openai/codex-sdk` | A stable, typed package | No steer, no answer to an approval, no question, no model list, no limits. It fails three of the six goals in section 1 |
| (c) `codex-acp` through the ACP driver | One driver for two providers | No limits and no Codex plan steps beyond ACP. It adds a third-party adapter between the owner and Codex |

The cost of (a) is a drift check: the driver checks the CLI version at `initialize` and reads with loose schemas (rule 4).

### 7.2. How does the owner add an ACP agent? Open: the owner picks.

| Option | For | Against |
|---|---|---|
| **(a) A command that the owner names: a name, a command, its arguments and its environment. Pick** | Zed (a custom agent) and T3 Code (a local ACP command) both have it. The runner runs only what the owner typed | The owner installs the agent first |
| (b) The ACP registry, plus (a) | Zed and T3 Code both have both. 46 agents in one list | The runner downloads and runs third-party code. That is a new security boundary: each update of the registry can change what runs |
| (c) A fixed built-in list, for example Gemini CLI only | No settings screen | The owner cannot add another agent. Decision 0013 asks for one driver that covers the others |

The stored shape of (a) is the same as the `cmd` and `args` of a registry entry, so (b) can come later with no change to the store.

### 7.3. Where does the app read the providers, models, efforts and modes before a thread exists? Open: the owner picks.

| Option | For | Against |
|---|---|---|
| **(a) A new runner path `GET /v1/providers`, plus an optional `effort` in `thread.create` and an `effort` session option. Pick** | The runner knows what is installed and signed in. A new path and new optional fields keep protocol version 1. T3 Code asks each provider for its state in the same way | A new path for the hub to pass through later |
| (b) New fields in `GET /v1/info` | No new path | `info` is the version check that each client reads first. A Codex probe of 21ms to 157ms slows each connect |
| (c) A fixed list for each provider in `chat/client` | No wire change | The Codex list on this Mac has 9 models that change with the CLI. An ACP agent's list exists only in the agent |

### 7.4. How does the app read the plan limits of the Mac? Open: the owner picks.

| Option | For | Against |
|---|---|---|
| **(a) A runner path `GET /v1/limits` with the latest windows of each provider. Pick** | One read for the Workspace row and Usage. Codex gives its limits with no turn | Claude has no limits until its first turn after a start of the runner |
| (b) The app takes the last `rate_limit.sample` of each provider from the thread logs | No new path | The app must read each thread log. The samples are old when no thread ran. Codex limits with no turn are lost |
| (c) No account view. Only the limit line of a thread | No new part | The quota bar of the Workspace row stays empty on a Mac with no hub. The desktop shell spec names this as a gap |

A part of (a) is open in each option: the 5-hour window of Claude on a Mac with a claude.ai sign-in is not measured. The host data has no `five_hour` sample.

### 7.5. How does the agent's plan go on the wire? Open: the owner picks.

| Option | For | Against |
|---|---|---|
| **(a) A new stored event `plan`: `{items: [{text, state}], note?}`. Each driver writes it. Pick** | ACP gives its plan as a session update, not a tool call, so it needs an event anyway. One shape for the screen. A new event type keeps version 1 | The Claude driver also writes it from `TodoWrite`, `TaskCreate` and `TaskUpdate`, or the client keeps two paths for a while |
| (b) The driver writes each plan as a tool step named `TodoWrite` with the Claude input shape | The client reads it today with no change | A fake tool call in the log. The tool steps of a turn count a step that the agent never made |
| (c) The client reads each native shape: the Codex plan item, the ACP update | No new event | Two new kinds of entry that no other client knows. Each new provider adds a reader to the client |

### 7.6. How does the question event take what Codex asks? Open: the owner picks.

| Option | For | Against |
|---|---|---|
| **(a) Keep the shape. The driver declines what does not fit: a secret, or a question with no options. Pick** | No change to the wire. The tool schema of Codex asks 2 to 3 options, so a question with no options is rare | A rare text-only question gets an empty answer and a line, not a card |
| (b) Let `options` be empty, for a text-only question, and add an optional `id` to each item | The card asks each Codex question | Protocol version 1 has `.min(2)` on `options`. A reader that checks the schema refuses the event. So this needs protocol version 2, or a new event type |
| (c) A second event type for a text-only question | Keeps version 1 | Two cards for one idea, and a second answer path |

ACP v1 has no question, so each option leaves ACP as it is. Elicitation in ACP v2 is out of scope (section 10).

## 8. Waves

No time is given: no measured base exists for one. No issue files exist yet. The owner's answers to section 7 come first.

| Wave | What it builds |
|---|---|
| 1 | The provider list and `GET /v1/providers`. The `effort` field, option and update. `makeDriver` picks the driver by provider. The client reads the providers |
| 2 | The Codex driver: the turn, steer, stop, resume, the map of section 5.4, approvals. It passes `driverContract` with a fake app-server |
| 3 | The plan limits: `GET /v1/limits`, the Codex samples, the Workspace row and Usage. The `plan` event and the agent's plan for Codex |
| 4 | The Codex question card. The ACP driver, its settings screen and its contract option |
| Later | Codex Plan mode. ACP v2 and elicitation. The ACP registry, if the owner picks it |

## 9. Done when

1. The Codex driver and the ACP driver each pass `driverContract`, on a fake app-server and a fake ACP agent.
2. One real Codex turn on the Mac answers a message, runs a command after an approval in place, and ends with one `result`.
3. One real ACP turn with Gemini CLI answers a message and ends with one `result`.
4. The new thread screen lists Claude and Codex with their models and efforts from `GET /v1/providers`. A provider with no sign-in shows its line.
5. The Workspace row shows the weekly window of the Mac with no hub, and Usage shows each window of each provider.
6. The agent's plan above the composer shows the plan of a Codex turn.
7. A Codex item kind that the driver does not know writes one log line and no event.
8. `bun preflight` passes.

## 10. Out of scope

- The hub, the sign-in of the app, and a runner on another machine: decision 0014.
- A sign-in flow in the app for Codex, Claude or an ACP agent (rule 1).
- The ACP registry and any download of an agent, unless the owner picks question 7.2 (b).
- ACP v2, elicitation, and the client `fs` and `terminal` capabilities.
- Codex Plan mode, review mode, sub-agents (`collabAgentToolCall`) and image items.
- Codex MCP elicitation and permission profile requests, past a decline.
- The cost in dollars of a subscription turn.
- The tools for threads, the pull request tools and references to other threads: the tools for threads spec.
- The thread panel, the sidebar, the question card and the runner code itself: this spec gives their changes, and their own specs build them.
