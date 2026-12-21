# The tools for threads in Codex and ACP

Wave 5. Spec: [more drivers](../spec.md), section 5.11. The server: [tools for threads](../../thread-tools/spec.md).

## What

1. The Codex driver passes the MCP server of the tools for threads in the `config` of `thread/start` and `thread/resume`: `mcp_servers.<name>` with its URL and an `Authorization: Bearer <token>` header of the thread.
2. The ACP driver passes the server in `mcpServers` of `session/new` and `session/load`. An agent that takes only stdio gets the stdio bridge of the tools for threads spec.
3. Both drivers get the URL and the token of the thread from the thread host, as the Claude driver does. Neither writes the token to a log or an event.
4. The stdio bridge: the runner binary with the argument `mcp-bridge` (tools for threads spec, section 5.4). It reads the URL and the header from its own environment, and relays each JSON-RPC line of stdin to the server and each answer to stdout. It ends when stdin closes.

All in `runner/drivers/codex/`, `runner/drivers/acp/`, `runner/mcp-bridge/` and the argument parse of `runner/main.ts`.

## Why

A Codex or an ACP thread gets the same tools as a Claude thread. T3 Code passes its server to Codex and to ACP agents the same way (spec section 2.5).

## Acceptance check

- A real Codex thread lists the tools of the thread and calls one.
- An ACP thread on the fake agent gets the server in `session/new`.
- A fake stdio-only ACP agent lists and calls a tool through the bridge.
- No log line and no event holds the token.
- `bun preflight` passes.

## Tests

1. "a Codex thread acts as another thread with the token of that thread"
2. "the bearer token of a thread shows in its log"

## Dependencies

Issues 06 and 09, and [issue 02 of the tools for threads spec](../../thread-tools/issues/02-tool-server.md), which builds the HTTP MCP server and the thread token.
