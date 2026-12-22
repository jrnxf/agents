# The ACP agents of the owner

Status: in review as a pull request.

Wave 5. Spec: [more drivers](../spec.md), sections 5.10 and 7.2.

## What

1. A table `acp_agents` in `runner/store/schema.ts`, with a migration: an id, the name, the command, the arguments (JSON) and the environment (JSON). Write each query with Drizzle (`AGENTS.md`).
2. Two commands in `chat/protocol/commands.ts`: `acp_agent.add` (name, command, arguments, environment) and `acp_agent.remove` (id). The runner applies them with the rule of one effect of the other commands.
3. At the start of the runner and at each add, the runner runs `initialize` on each agent and keeps the answer. A failed check gives a provider that is not ready, with the error as its `reason`.
4. Each agent joins `GET /v1/providers` with kind `acp`. Its models and modes come from its last session, else only "Default". `makeDriver` makes an ACP driver (issue 09) for its threads.
5. Settings → Providers → Add agent (`web/src/routes/settings.tsx`): the form of the name, the command, the arguments and the environment. Under the environment: "Stored as plain text on this Mac. Sign in through the agent when you can." Each agent shows its state and a Remove button.
6. The runner never downloads an agent.

## Why

The owner picked a command that they name, as Zed and T3 Code offer (spec section 7.2). The stored shape matches the `cmd` and `args` of an ACP registry entry, so the registry can come later with no change to the store.

## Acceptance check

- The owner adds Gemini CLI as `gemini` with `--acp`, and the new thread screen lists it as ready.
- An agent with a command that does not exist shows its error and is not ready.
- A remove takes the agent off the list. Its threads keep their logs.
- `bun preflight` passes.

## Tests

1. "an added agent with a wrong command shows as ready"
2. "an agent added twice by a retry shows two times"

## What the work changed

- The id of an agent is the id of its `acp_agent.add` command. Its threads name it as their provider, and it cannot clash with `claude` or `codex`.
- The runner commands go to a new path, `POST /v1/commands`, with their own schema (`runnerCommandSchema`). They name no thread, so they stay out of the thread commands.
- A new table `runner_receipts` keeps the receipt of each runner command with a SHA-256 of the command, not the command. The body holds the environment, and a remove must leave no copy of it. A retry after a remove gets the first receipt and adds nothing.
- `acp_agents` also has `added_at`, `modes` and `models`: the lists of the last session, so a restart keeps them (item 4).
- A provider of kind `acp` has an `agent` field: the command, the arguments and the names of the environment, never a value. Settings shows the values masked.
- `acp_agent.remove` of an id that no agent has is refused with the new code `agent_unknown`.
- The add answers after the check of the agent (at most 15s), so Settings shows the state at once. OpenCode answered `initialize` in about 4.6s on a Mac.
- The two lines in `runner/server/server.ts` that serve `/v1/commands` and pass the agents to `GET /v1/providers` wait for the release of a claim on that file. The logic is in `runner/server/runner-commands.ts`.
- The dev variable `AGENTS_RUNNER_ACP_AGENTS` of issue 09 is gone: the store replaces it.

## Dependencies

Issue 09.
