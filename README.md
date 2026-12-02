<p align="center">
  <img src="docs/images/logo.svg" width="72" height="72" alt="agents">
</p>

<h1 align="center">Agents that work while you don't.</h1>

<p align="center">agents is a small, self-hosted app that runs your own Claude agents. Anyone can install it, and each install serves one user. You write an agent in one TypeScript file. It runs on a schedule, on a webhook or when you start it, and you watch, steer and approve each run from a browser or your phone.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Bun-1.4.3%2B-171717" alt="Bun 1.4.3 or later">
  <img src="https://img.shields.io/badge/PostgreSQL-17-171717" alt="PostgreSQL 17">
  <img src="https://img.shields.io/badge/Claude_Agent_SDK-0.3-171717" alt="Claude Agent SDK 0.3">
  <img src="https://img.shields.io/badge/runs_on-one_machine-171717" alt="Runs on one machine">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/run-dark.png">
    <img src="docs/images/run-light.png" width="800" alt="A finished run of an agent in the agents UI: the sidebar lists the agents, and the transcript shows the steps of the run, two tool calls that read notes, and the final plan for the week, with the time, tokens and cost of each step">
  </picture>
</p>

## Write an agent

An agent is one file in `agents/`. It names its model, its triggers, its tools, the tools that need your approval, and its budget. The platform does the rest.

```ts
import { defineAgent, manual, schedule } from "@jrnxf/agents/define"
import { fetchPage, kv } from "@jrnxf/agents/tools"

import { digestPrompt } from "./digest-prompt"
import { mailSend } from "./tools/mail"
import { rssFetch } from "./tools/rss"

export default defineAgent({
  id: "daily-digest",
  description: "Morning summary of feeds",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [
    schedule({ cron: "0 7 * * *", timeZone: "Etc/UTC", catchUp: "12h" }),
    manual({ input: { label: "Note for this run", required: false } }),
  ],
  tools: [rssFetch, fetchPage, kv.get, kv.set, mailSend],
  policy: { "mail.send": "auto", "kv.set": "auto" },
  budget: { usdPerMonth: 10, atBudget: "queue" },
  limits: { maxTurns: 40 },
  title: ({ now }) => `Digest for ${now.toISOString().slice(0, 10)}`,
  prompt: ({ now, input }) => digestPrompt(input, now),
})
```

A new agent needs no change to the platform or the UI. It shows in the sidebar at the next start.

## What you get

- **Three triggers.** A cron schedule that catches up on a slot it missed, a signed webhook, and a start by hand with optional input.
- **Webhooks with no open port.** A relay, a Cloudflare Worker, takes each delivery from the internet and puts it in a queue. Your machine pulls the queue.
- **An event watcher.** When a check fails on GitHub, the `event-watcher` agent reads the log and the change. Then it tells you the likely cause on your phone. It needs a GitHub App and the relay ([setup](docs/host.md#github-events)).
- **Four controls.** Cancel a run, steer it with a message, approve or deny a tool call, and retry from the step that failed.
- **A live transcript.** Each step streams over SSE, with its time, tokens and cost. A run survives a restart of the service.
- **Budgets that protect your plan.** Each agent has a weekly or monthly limit. The platform also keeps a ceiling on the Claude plan limits, so your own work always has room.
- **Phone approvals.** Web Push sends an approval to your phone. Install the UI on the Home Screen, tap the notification, and answer.

## Run it

The fake service plays recorded runs. It needs no database, no key and no model.

```sh
bun install
bun run build
bun platform/cli.ts dev
```

Then open `http://127.0.0.1:3000`.

The real service needs PostgreSQL 17 and a Claude credential. Copy `.env.example`, fill it, then run `bun run start`. The service applies its migrations at each start. [Host](docs/host.md) lists each variable and the full install on a Linux machine with systemd.

## Two payment pools

Each agent uses one pool, and the service gives its process exactly one credential.

| Pool | Credential | Use it for |
|---|---|---|
| `plan` | `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` | Work that fits in your Claude plan limits |
| `api` | `ANTHROPIC_API_KEY` | Unattended work that must not use the plan, such as the digest and the event watcher |

## Documentation

- [Spec](SPEC.md): the source of truth for every behaviour
- [Event watcher spec](docs/specs/m2-event-watcher.md): the relay, the read tools and the agent
- [Host](docs/host.md): what the machine must provide, the install, the update, the logs and the setup for GitHub events
- [Release check](docs/release.md): the steps before and after each merge to `main`, and the manual checks
- [Criteria](docs/criteria.md): the success criteria, each with its test or manual check
- [Decisions](docs/decisions/0001-plan-decisions.md): the choices made while the plan was written

## Development

```sh
bun run check       # typecheck, lint, format, unit tests and Playwright
bun run test:live   # calls the real model and costs tokens
```

The service is one Bun process next to Postgres. The Claude Agent SDK is the only agent loop, graphile-worker is the queue and the cron, and the UI is React with TanStack Router, TanStack Query and Base UI.
