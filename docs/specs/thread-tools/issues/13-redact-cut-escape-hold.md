# A delta break inside an escape lets the token around it through

Status: not built. Found in the review of PR 710. Main has the same leak. PR 710 tried a fix in four rounds, and each round left a new leak, so PR 710 dropped it. This issue holds what those rounds learned.

Follow-up of PR 696 and PR 710. Spec: [tools for threads](../spec.md), rule 3 (the token stays out of what the agent and the screens see) and the redact of the live text in `runner/mcp/redact.ts`.

## What

The live sink hides the thread token in text that a driver streams. It sees the text one delta at a time. A delta can end inside an escape: a lone `\`, `\u` with fewer than 4 hex digits, `\x1b`, or `\x1b[` with parameter bytes and no final byte. Neither delta then holds the whole escape, so the sink sees no gap, and the token characters on each side of the escape can go out raw.

Example, with a token of 43 characters split into `A` (20) and `B` (23):

- Deltas: `{"t":"A\`, then `n` and `B"}`.
- Main shows the token characters on both sides of the escape raw.
- The whole text in one delta shows none.

## What the PR 710 rounds tried

PR 710 held a cut escape, and the token characters just before it, until the next delta. Each review round found a new input that the hold made worse than main:

1. A whole escape just before the cut one: `id=A\n\`, then `t done`.
2. A run longer than the hold (42 characters) before a cut colour code.
3. A long run before a cut `\` or `\u0`, and a held run that a stored event sends out alone.
4. A colour code of more than 64 bytes, then a short run of the token, then a cut `\`: `"\x1b[" + "1;".repeat(40) + "31m" + token.slice(4) + "\\"`, then `"x done"`. Main shows 1 character, the hold showed 39.
5. A stored event after a colour code of 65 to 128 bytes and a long run: `"\x1b[" + "1;".repeat(40) + "31m" + token.slice(30) + token.slice(0, 29)`, then a stored event. Main shows 13, the hold showed 29.

Each fix closed the case before it and opened the next. A fix needs an argument that covers every path, not one more case.

## The rule a fix must keep

Each run of token characters that goes out must have both ends checked when it goes out, or its end must wait in the held tail with the next character. "Checked" means that a gap, a cut, the start or end of the stream, or a mark is next to the end in the same text. A run whose start went out while its rest waits must also have its start piece checked across the split.

A fix states, for each path of `heldOf`, `live()`, `tailAlone` and `out()`, why the rule holds. It covers every escape kind (lone `\`, `\u` with 0 to 3 hex digits, `\x1b`, `\x1b[` with any number of parameter bytes, so also more than any hold cap), every run length (0, 1 to 42, more than 42), and every end of a held tail (the next delta, a stored event, an approval or question, a step change, a command gap, the turn end).

## Acceptance check

- Each input above shows no piece of 6 or more token characters, and no more than main.
- The every-split probe of the fourth PR 710 review (every escape kind, run length and split, with a stored event, an approval or the end at the split) finds 0 cases worse than main.
- The every-split fuzz and the random fuzz of the PR 710 reviews find 0 regressions against main and 0 lost characters on at least 3 seeds each.
- A check on about 4 MB of repository text with colour codes and escapes added finds no more false marks than main.
- A security review approves, with the argument above walked over the new code.
- `bun preflight` passes.

## Tests

1. "a token split by an escape that a delta break cuts leaves no raw piece", with the inputs above as its cases.

## Depends on

PR 710. Issue 12 changes the same functions, so one writer can build both.
