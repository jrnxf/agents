# A whole escape just before a delta break lets the rest of the token through

Status: built in PR 764. Found in the third security review of PR 710. Main has the same leak.

Follow-up of PR 696 and PR 710. Spec: [tools for threads](../spec.md), rule 3 (the token stays out of what the agent and the screens see) and the redact of the live text in `runner/mcp/redact.ts`.

## What

The live sink hides the thread token in text that a driver streams. It sees the text one delta at a time. A delta can end just after a whole escape that ends in a token character: `\n` or `é` in JSON text, or a colour code such as `\x1b[1m` in tool output. The next delta then starts with the rest of the token.

Example, with a token of 43 characters split into `A` (20) and `B` (23):

- Deltas: `=A\n`, then `B.done`.
- Main shows the 23 characters of `B` raw, and 43 token characters in all.
- The whole text `=A\nB.done` in one delta shows none.

The sink must treat a whole escape at the end of a delta as a gap, so that the start of the next delta is checked as a possible rest of the token.

## Two quick fixes that failed

Both were tried in the third review of PR 710, with the every-split fuzz of that review:

1. **Send the escape whole and count it as a gap.** An escape such as `\x1b[1h` before a token that starts with `h` then splits the whole token in two, so the whole-token redact misses it. The fuzz found 924 regressions against main.
2. **Hold the start of the escape until the next delta.** The hold then reads `\u` as a gap when the next delta does not end the escape, and marks runs that are not the token. The fuzz found about 9,700 regressions against main per seed.

## The rule a fix must keep

Each run of token characters that goes out must have both ends checked when it goes out, or its end must wait in the held tail with the next character. "Checked" means that a gap, a cut, the start or end of the stream, or a mark is next to the end in the same text. A run whose start went out while its rest waits must also have its start piece checked across the split.

A fix states, for each path of `heldOf`, `live()` and `tailAlone`, why the rule holds. It covers every escape kind (lone `\`, `\u` with 0 to 4 hex digits, `\x1b`, `\x1b[` with any number of parameter bytes) and every run length (0, 1 to 42, more than 42).

## Acceptance check

- The example above shows no piece of 6 or more token characters.
- The every-split fuzz and the random fuzz of the PR 710 reviews find 0 regressions against main and 0 lost characters on at least 3 seeds each.
- A check on about 4 MB of repository text with colour codes and escapes added finds no more false marks than main.
- A security review approves, with the argument above walked over the new code.
- `bun preflight` passes.

## Tests

1. "a token split after a whole escape at a delta break leaves no raw piece"

## Depends on

Nothing. PR 710 closed unmerged. Issue 13 changes the same functions, so one writer can build both.
