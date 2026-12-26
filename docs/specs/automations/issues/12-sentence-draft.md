# The sentence draft

Status: planned.

Wave 3. Spec: [automations](../spec.md), section 5.13.

## What

1. A new call in the driver contract (`runner/drivers/contract.ts`): a prompt, no tools, a JSON shape for the answer, a limit of 15s. Build it in the Claude and the Codex driver. An ACP driver says that it has none.
2. `POST /v1/automations/draft` on the runner: the text and the zone give a draft (the fields that the sentence set, each guess, each part that was not read).
3. A cron rule in the text is read by the cron check, with no model call.
4. The phone path: the hub passes the request down the line of the runner and the answer back. Update the hub copy spec. With the runner away, the answer says so.
5. The shared preview part for the page, the form and the palette: a skeleton while the read runs, then the summary sentence, the next three times, each guess as a calm line with Change, and each unread part.
6. Enter on a shown preview creates. A first Enter during the read waits for the preview.

## Why

The owner wants natural language first, in each place that makes an automation. The provider sign-in is on the runner, so the read runs there.

## Acceptance check

- The bug tests below pass with the fake driver.
- `bun preflight` passes.

## Tests

1. "enter during the read makes an automation that the owner never saw"
2. "a sentence with no repository makes an automation with no place and no notice"
3. "a cron rule in the field costs a model call"

## Dependencies

The API.
