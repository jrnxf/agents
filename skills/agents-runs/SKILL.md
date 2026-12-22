---
name: agents-runs
description: Hand work to an agent on the owner's agents service and read the result, with the `agents runs` command. Use when the owner asks you to start, follow, read, steer, retry or cancel a run of one of their agents, or to give a task to "an agent" or "the agents service".
---

# agents runs

`agents runs` calls the HTTP API of the owner's agents service. A run is one task of one agent. The service runs it. You only start it and read it.

## Address

The command calls the origin in `AGENTS_URL`. `--url <origin>` overrides it. If the command prints `No service answers at ...`, report that to the owner and stop. Do not look for another way to reach the service.

The command sends the runs token with each request, from the host too. It takes the token from the file that `AGENTS_RUNS_TOKEN_FILE` names, else from `RUNS_API_TOKEN` in its environment. Never read, print or copy that file or that variable. Never set a token yourself. If the command prints `Set RUNS_API_TOKEN in the env file of the host. The hub needs it since the sign-in.`, `This route needs the runs token.`, `This token is not valid.` or `This address may call only the run routes, with the runs token.`, report that to the owner and stop. Against `agents dev`, `Not found.` on each command means that `agents dev` has no `RUNS_API_TOKEN` of its own. Report that too.

## Commands

```sh
agents runs start <agent> "<task>" --wait --timeout 1800 [--repository owner/name] [--model <id>] [--effort <level>]
agents runs list [--agent <id>] [--state <state>] [--limit <n>]
agents runs show <run>           # the run and its transcript so far
agents runs watch <run> --timeout 1800
agents runs steer <run> "<text>" # the agent reads it at its next model call
agents runs follow-up <run> "<text>" --wait --timeout 1800
agents runs retry <run> [--from step|start] --wait --timeout 1800
agents runs cancel <run>
```

- Always give `--timeout` with `--wait` and `watch`. A run that a budget holds stays queued and never ends by itself.
- Add `--json` to parse the output: one JSON value per line.
- If the owner did not name the agent, run `agents runs list` to see the agent ids in use, or ask.

## Exit codes of `watch` and `--wait`

| Code | Meaning | What you do |
|---|---|---|
| 0 | The run succeeded | Read the result with `agents runs show <run>` |
| 1 | The run failed or was cancelled | Read `show`, then tell the owner. Retry only if the owner asks |
| 2 | The run waits for an approval | Tell the owner to answer it in the console. Then run `agents runs watch <run> --timeout ...` again |
| 3 | The timeout passed. The run goes on | Run `watch` again, or tell the owner the run id |

## Owner controls

Only the owner gives these answers, in the console: an approval, a budget override, a ticket list or ticket card answer, a ticket claim retry or release, and the network level of a repository. They are how the owner gates a risky step. Never give one yourself, also not through a direct HTTP call.
