# The plan limits in the app

Wave 5. Spec: [more drivers](../spec.md), section 5.8.

## What

1. The client reads `GET /v1/limits` of the runner, through `web/src/api/`. A runner with no such path gives no limits, and the parts below stay empty.
2. The quota bar of the Workspace row (`web/src/api/workspace-view.ts`, `web/src/components/workspace/parts.tsx`) reads it when no hub is there. It shows the weekly window of the provider with the highest use: "Codex 41% of week".
3. Usage (`web/src/routes/usage.tsx`) gets a "This Mac" section: each window of each provider, its use, and its reset time ("Resets in 3h").
4. The composer (`web/src/components/thread/thread-composer.tsx`) shows one line when a window of the provider of the thread has the status `allowed_warning` or `rejected`: "Codex: 5h limit at 92%. Resets in 42m." or "Codex: 5h limit reached. Resets in 42m."
5. The fake source serves `/v1/limits` with a window at 92%.

## Why

The quota bar and Usage have no data on a Mac with no hub (desktop shell spec section 5.12). The composer line follows the "only when it is close" rule of the thread screens spec, section 6.3, item 4.

## Acceptance check

- On this Mac with no hub, the Workspace row shows a weekly window, and Usage lists the Codex and the Claude windows.
- A window at 92% in the fake source shows the composer line. A window at 50% shows no line.
- Take one screenshot of Usage and one of the composer line for the pull request.
- `bun preflight` passes.

## Tests

1. "the composer warns about the limit of another provider"

## Dependencies

Issue 08.
