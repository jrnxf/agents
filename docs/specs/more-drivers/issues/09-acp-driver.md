# The ACP driver

Wave 4. Spec: [more drivers](../spec.md), sections 2.3, 5.3, 5.4, 5.5 and 5.6.

## What

1. Add `@agentclientprotocol/sdk` to the root `package.json`, pinned. Read its API through Context7 or its source before you use it. Write the reason in the pull request.
2. `runner/drivers/acp/driver.ts`: the `Driver` for one ACP agent, given its command, arguments and environment. One process for each thread, in a process group of its own. It ends 2m after the last turn when the agent says `loadSession`, and 30m after when it does not (spec section 5.3).
3. `initialize` with `protocolVersion: 1` and no `fs` and no `terminal`. `session/new`, or `session/load` with the saved id on a new process when the agent can load. `session/prompt`, `session/cancel`, `session/set_mode` and `session/set_config_option`.
4. The map of ACP to events of spec section 5.4, in `runner/drivers/acp/map.ts`. `plan` writes the `plan` event of issue 02.
5. A permission request becomes one `approval` with the options of the agent, one to one. A stop answers `cancelled`.
6. The stop reasons map to the result as spec section 5.3 says. `steer` rejects, and the session frame gives `can.send.whileBusy: "queue"`.
7. An auth error fails the turn with the auth method text of the agent.
8. A fake ACP agent in `runner/drivers/acp/fake-agent.ts`. The driver passes `driverContract` with `processPerTurn: false` on it.

## Why

One generic ACP driver covers the other agents (decision 0013). The process life values are those of T3 Code (spec section 2.5).

## Acceptance check

- The contract passes on the fake ACP agent.
- One real turn with Gemini CLI (`gemini --acp`) answers a message and ends with one `result`. If Gemini CLI is not installed on this Mac, say so in the pull request and run the turn with another ACP agent that is.
- A second turn of the same thread reuses the process.
- `bun preflight` passes.

## Tests

1. "a stop leaves an ACP prompt running"
2. "an ACP agent that cannot load a session loses its context between two turns"
3. "a second ACP plan update shows beside the first in place of over it"

## Dependencies

Issues 01, 02 and 06 (the contract option).
