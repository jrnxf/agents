# The tool server and the thread token

Status: open.

Wave 1. Spec: [tools for threads](../spec.md), sections 5.1 to 5.4, rules 2 and 3, and section 6, items 11 to 14.

## What

1. `runner/tools/`: the type of a tool (a zod input, a description, a handler that takes the context of the calling thread, and a mark for a tool that changes something). The tools `thread.read` and `thread.list` (spec section 5.5 and 5.10). `thread.read` cuts its text at 30,000 characters and gives a cursor.
2. `runner/mcp/registry.ts`: the token registry. `issue(thread)` makes 32 random bytes in base64url and keeps only the SHA-256 hash. `resolve(token)` gives the thread, or nothing. `revoke(thread)` and `revokeAll()`. A token resolves only while its thread has a turn that runs (the live-turn gate).
3. `runner/mcp/server.ts`: one `Bun.serve` on `127.0.0.1`, port 0, with `idleTimeout: 0`. Two paths, `/mcp/thread` and `/mcp/pr`, each a `WebStandardStreamableHTTPServerTransport` with no session id and JSON answers. The checks in this order: an `Origin` header gives 403, a wrong `Host` gives 403, no token or an unknown token gives 401, a thread with no live turn gives 401. In `plan` mode, a tool with the change mark returns an error result.
4. `runner/main.ts` starts the server before the thread hosts and stops it at shutdown. The thread host asks the registry for the token when a turn starts, and revokes it on delete.
5. The Claude driver: `queryOptions` adds `mcpServers` (both paths, the `Authorization` header, `timeout: 3_900_000`), `mcpServersDelivery: "initialize"` and `allowedTools: ["mcp__thread__*", "mcp__pr__*"]`. The driver gets the base URL and the token through the turn it runs, not from a global.
6. The `pr` path serves an empty tool list until issue 05.
7. The runner never logs the `mcpServers` option or a token. The session store holds neither.

## Why

Every tool of this spec runs through this server. The owner picked an HTTP MCP server with a token for each thread (spec section 7.1), as T3 Code does. The token must stay off the command line and out of the shell of the agent (rule 3), and a browser page on the Mac must not reach the server.

## Acceptance check

- A real Haiku turn calls `thread.list` and gets the threads of the runner. The tool step shows as `thread.list` in the screens. Record the run under `tests/fixtures/` for a replay.
- `ps -o args` of the Claude Code process of a turn holds no token.
- A request with `Origin: http://example.com` gets 403. A request with the token after the turn ended gets 401.
- `bun preflight` passes.

## Tests

1. "the token of a thread is on the command line of Claude Code"
2. "a call with a token after its turn ends still acts as the thread"
3. "a request from a browser page reaches a tool"
4. "a token of a deleted thread still resolves"
5. "a thread in plan mode can call a tool that changes something"
6. "the thread token shows in the runner log"

## Files

New: `runner/mcp/`, `runner/tools/`. Changed: `runner/main.ts`, `runner/drivers/claude/driver.ts`, `runner/thread/host.ts` (the token at turn start and at delete).

The other build of the Mac app changes `runner/thread/host.ts` (the failed state) and `runner/drivers/claude/driver.ts` (the steer read check) now. Start this issue after those two land, or keep the change in each file to a few lines and rebase.

## Dependencies

None for the server. The `thread.read` result names `pullRequests` only after issue 01. Leave them out until it lands.
