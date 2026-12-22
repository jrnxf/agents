# The plan limits in the app

Wave 5. Spec: [more drivers](../spec.md), section 5.8.

Status: in review as a pull request.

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

1. "the composer warns about the limit of another provider": `web/src/api/limits-view.test.ts`, named "the composer warns only about the limit of the provider of the thread", with the bug in a comment.

## Dependencies

Issue 08.

## Changes to the plan

- The Workspace row has about 100px for the bar and its text, and the bar with "Codex 41% of week" needs 138px. "Codex 41%" still passed the edge with 100%, so the row shows the bar and "41%". The hub quota does the same in place of "41% of week". The title says "Codex weekly limit: 41% used. It resets Thu 09:00." The Usage row of the Workspace sidebar has no bar, so it shows "Codex 41% of week".
- The composer line sits under the field, in the place of the disabled line and the error line. A reached window shows in the warning color.
- In the shell, Usage reads the host API, so with no hub it showed only "Pair a hub to see this.". It now shows the "This Mac" section, and under it "Pair a hub to see the runs and the spend of your agents." With a hub, the section shows after the safety line. That needed one changed line in `web/src/router.tsx`: the Usage route takes `UsageRoute`.
- The app hides a window past its reset time until the next read, as the runner does.
- The fake source has a Claude 5h window at 92% (`allowed_warning`), so each fake Claude thread shows the line. The Codex 5h window is at 50%, so a fake Codex thread shows none. The Codex weekly window has the highest use, so the Workspace row reads "41%".
- "This Mac" keeps the height of its skeleton of four cards in each state (two cards, no limits, an error), so nothing under it moves. In the shell, the loader of Usage reads the limits, so the screen opens with its meters. When the runner names Codex as not ready, the section says "Sign in to Codex to see its limits."
- A limits read does not start or wait for a Codex probe when the last probe answered not ready, so a signed-out Codex does not hold each read for up to 5s.
