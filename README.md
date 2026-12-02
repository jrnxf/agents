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

This repository holds the app and no agents. Your agents live in your own project, one file each in `agents/`. An agent names its model, its triggers, its tools, the tools that need your approval, and its budget. The app does the rest.

```ts
import { z } from "zod"

import { defineAgent, defineTool, manual } from "@jrnxf/agents/define"

export const greet = defineTool({
  name: "hello.greet",
  description: "Greet one person by name.",
  effect: "write",
  input: z.object({ name: z.string().trim().min(1).max(80) }),
  handler: async ({ name }) => `Hello, ${name}!`,
})

export default defineAgent({
  id: "hello",
  description: "Greets a person",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [manual({ input: { label: "Name", required: true } })],
  tools: [greet],
  policy: { "hello.greet": "auto" },
  budget: { usdPerMonth: 1, atBudget: "queue" },
  limits: { maxTurns: 4 },
  title: ({ input }) => `Greet ${String(input ?? "")}`,
  prompt: ({ input }) => `Greet ${String(input ?? "")} with hello.greet.`,
})
```

A new agent needs no change to the app or the console. It shows in the sidebar at the next start. [Agents](docs/agents.md) explains each field.

## What you get

- **Three triggers.** A cron schedule that catches up on a slot it missed, a signed webhook, and a start by hand with optional input.
- **Four controls.** Cancel a run, steer it with a message, approve or deny a tool call, and retry from the step that failed.
- **A live transcript.** Each step streams over SSE, with its time, tokens and cost. A run survives a restart of the service.
- **Budgets that protect your plan.** Each agent has a weekly or monthly limit. The platform also keeps a ceiling on the Claude plan limits, so your own work always has room.
- **Phone approvals.** Web Push sends an approval to your phone. Install the UI on the Home Screen, tap the notification, and answer.

## Install

Until `@jrnxf/agents` is on npm, install it from a packed copy of this repository:

```sh
git clone https://github.com/jrnxf/agents && cd agents
bun install
bun pm pack            # builds the console and writes jrnxf-agents-<version>.tgz
```

Then start your project from [examples/starter](examples/starter):

1. Copy `examples/starter` to a new folder.
2. In its `package.json`, set `@jrnxf/agents` to `file:` and the path of the tarball, for example `"file:/home/user/agents/jrnxf-agents-0.1.0-pre.1.tgz"`.
3. Run `bun install`, then `./node_modules/.bin/agents check`. It prints `hello`. After a new pack with the same version, run `bun install --force`: a plain `bun install` keeps the old copy, because the name of the tarball is the same.
4. Copy `.env.example` to `.env`. Set a PostgreSQL 17 database and a Claude credential.
5. Run `./node_modules/.bin/agents start`, then open `PUBLIC_ORIGIN`.

To try the console with no key, run `./node_modules/.bin/agents dev`. It plays recorded runs of sample agents on a throwaway database. It needs the PostgreSQL 17 programs (`initdb`, `pg_ctl`) on `PATH`. [examples/daily-digest](examples/daily-digest) is a full project with its own tools, a mail and tests.

## Commands

Run each command in the folder of your project. It loads the agents of `./agents`. Run the `agents` command that your project installed, at `./node_modules/.bin/agents`. Do not run `bunx agents`: with no local install, it fetches the npm package `agents`, which is not this app, and runs it with your secrets.

| Command | What it does |
|---|---|
| `./node_modules/.bin/agents start` | Applies the migrations, then runs the service and serves the console |
| `./node_modules/.bin/agents check` | Loads each agent and prints its id. Use it in CI |
| `./node_modules/.bin/agents migrate` | Applies the database migrations |
| `./node_modules/.bin/agents store list\|get\|set` | Reads or writes the store of an agent |
| `./node_modules/.bin/agents reset [--all] [--yes]` | Deletes the run history, or every table with `--all` |
| `./node_modules/.bin/agents sandbox build` | Builds the Podman image for agents with a workspace |
| `./node_modules/.bin/agents dev` | Plays recorded runs with the fake service. It needs no key |

[Host](docs/host.md) lists each environment variable and the full install on a Linux machine with systemd.

## Two payment pools

Each agent uses one pool, and the service gives its process exactly one credential.

| Pool | Credential | Use it for |
|---|---|---|
| `plan` | `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` | Work that fits in your Claude plan limits |
| `api` | `ANTHROPIC_API_KEY` | Scheduled work that must not use the plan |

## Documentation

- [Agents](docs/agents.md): how to write an agent, a tool and its tests
- [Host](docs/host.md): what the machine must provide, the install, the update and the logs
- [Spec](SPEC.md): the source of truth for every behaviour
- [Criteria](docs/criteria.md): each success criterion and the test that proves it
- [Release check](docs/release.md): the steps before each release of the app

## Development of the app

```sh
bun install
bun run check       # typecheck, lint, format, unit tests, Playwright and the pack check
bun run test:live   # calls the real model and costs tokens
```

This repository has no `agents/` folder, so `bun run start` here fails. Run the service from a project such as `examples/starter`. To see the console during work on the app, run `bun run build`, then `bun platform/cli.ts dev`.

The service is one Bun process next to Postgres. The Claude Agent SDK is the only agent loop, graphile-worker is the queue and the cron, and the UI is React with TanStack Router, TanStack Query and Base UI.
