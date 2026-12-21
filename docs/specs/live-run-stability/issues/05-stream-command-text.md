# Show the command as it streams, with no empty bar

Status: built in PR 317.

Wave 2. Spec: [a live run page that does not flicker or jump](../spec.md), rule 1.

## What

1. While the model writes the input of a Bash call, show the command text as it arrives, in the live slot. It is append-only text, so it shows live.
2. Until the first characters of the command arrive, the live slot keeps "Thinking". It does not show an empty row.
3. Remove the grey placeholder bar of a call with no input.
4. Check what the stream gives today: the partial input of a tool call (`input_json_delta` in the SDK stream) and whether the mapper (`chat/server/mapper.ts`) forwards it. If it does not, forward the partial `command` field of a Bash call.
5. The row keeps its width: the command truncates with an ellipsis, and the time and chevron stay at the right edge from the first frame.

## Why

A Bash row showed an empty grey bar for 0.7–1.2s, then the text appeared and the timer jumped about 320px to the right (spec 2.1). React: "Replacing visible UI with a fallback creates a jarring user experience." VS Code hides a streaming tool row with no content, and shows the streamed text when it exists. All the apps read show append-only text live.

## Acceptance check

- In the fake service, a Bash call shows its command growing while it streams, and never an empty bar.
- The time and the chevron do not move between the first and the last frame of the row.
- `bun preflight` passes.

## Tests

1. "a Bash call shows an empty bar while its command streams"

## Dependencies

Issue 03. Issue 02 removes the timer while the input streams.
