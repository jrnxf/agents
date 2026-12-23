# A Codex or ACP thread with no place folder can write in the data folder

Status: not built. A follow-up of issue 21.

Issue 21 closed the data folder to the writes of a Claude thread with a deny rule. The Codex and ACP drivers have no such rule. Spec: [the runner](../spec.md), section 5.9 ("The data folder stays outside every folder the agent can write"). Code: `runner/main.ts` (the `cwd` of a Codex thread), `runner/drivers/acp/agents.ts` (the `cwd` of an ACP thread), `runner/drivers/codex/driver.ts` (`workspace-write`).

Severity: medium. These drivers get no `files` folder, so the swap of issue 20 does not apply to them. But a prompt-injected agent can still change the store, the copies or the runner binary of the data folder with no approval.

## What

1. **A Codex thread with no place folder.** It runs in the home folder (`place.folder ?? homedir()` in `runner/main.ts`). The driver starts Codex with `sandbox: "workspace-write"`, which lets the agent write in its working folder. The data folder `~/Library/Application Support/agents` is under it. A place folder that is the home folder, or any folder above the data folder, gives the same write.
2. **An ACP thread with no place folder.** The same `cwd` (`runner/drivers/acp/agents.ts`). What the agent can write then depends on the agent and its own sandbox.
3. Pick a fix for each driver. For Codex, check first whether a permission profile of the Codex version that the runner uses can deny a subpath of a writable root (`"none"`), as Codex already keeps `.git`, `.codex` and `.agents` read-only inside writable roots. Else give such a thread a working folder of its own outside the data folder, or refuse the thread.

## Why

The rule of spec section 5.9 says that the data folder stays outside every folder the agent can write. Today it holds only for Claude threads.

## Acceptance check

- A Codex thread with no place folder, or with a place folder above the data folder, cannot write in the data folder from its shell or from its file tools with no approval.
- The spec rule names the Codex and ACP cases, and what holds for each.

## Tests

1. "a Codex thread with no place folder cannot write in the data folder" (at the lowest level that proves it).

## Dependencies

Issue 21.
