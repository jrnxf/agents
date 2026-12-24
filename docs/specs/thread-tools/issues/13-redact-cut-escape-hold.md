# A delta break inside an escape lets the token around it through, and two smaller redact fixes

Status: built in PR 764. Found in the review of PR 710. Main has the same leak. PR 710 tried a fix in four rounds, and each round left a new leak. Its last re-check then found a leak in its two smaller fixes too, so PR 710 closed unmerged. This issue holds all three parts and what those rounds learned.

Follow-up of PR 696 and PR 710. Spec: [tools for threads](../spec.md), rule 3 (the token stays out of what the agent and the screens see) and the redact of the live text in `runner/mcp/redact.ts`.

## What

The live sink hides the thread token in text that a driver streams. It sees the text one delta at a time. A delta can end inside an escape: a lone `\`, `\u` with fewer than 4 hex digits, `\x1b`, or `\x1b[` with parameter bytes and no final byte. Neither delta then holds the whole escape, so the sink sees no gap, and the token characters on each side of the escape can go out raw.

Example, with a token of 43 characters split into `A` (20) and `B` (23):

- Deltas: `{"t":"A\`, then `n` and `B"}`.
- Main shows the token characters on both sides of the escape raw.
- The whole text in one delta shows none.

## Two smaller fixes from PR 710

Both parts below were in PR 710. Each one made a case worse than main, so each one waits for this issue.

### An unfinished colour code is one gap

`\x1b[` with parameter bytes and no final byte should count as one gap, so its digits do not join the next run. Before, in a stored event, `\x1b[1-<rest>` let `1-` join the run, and the rest of the token showed raw.

PR 710 changed the gap pattern to `\x1b\[[0-9;?]*[@-~]?`. That takes the digits after a bare `\x1b[` into the gap. A token with 6 or more digits in a row (about 5.5e-4 of tokens) then shows those digits raw: with a token that holds `812345`, the text `x\x1b[812345 done` goes out raw, and main marks the digits. A fix lets the run check also test the digits that a colour code with no final byte took.

### Glue after a mark

After a mark, main drops every token character glued to it, so the `s` of `<token>s` goes too. PR 710 kept the glue after the first character that the token does not hold, unless the glue held a piece of 6.

That glue can run to the end of a delta, or out of a held tail at a flush, and go on in the next delta, where no check sees it. Example, with the token `Q7x`×7 + `-` + `Zp9`×7: `see <token>s`, then `"s"×37 + token[0:5]`, then `token[5:10] + ".more"`. PR 710 showed 10 raw characters in a row, and main 5. A fuzz with long glue runs found about 1,100 cases worse than main per seed.

The narrowed rule that the last re-check measured: keep the glue only when a character outside the token's alphabet ends it inside the same live text. In `tailAlone`, and when the lead reaches the end of the text, drop it whole as main does. That rule gave 0 cases worse than main on 4 seeds of the glue fuzz and on every other harness.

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

- The `minPiece` comment of main stays true after the fix: after a mark, a client sees no more than 5 raw characters of the token in a row.
- The digit case above (`x\x1b[812345 done` with a token that holds `812345`) shows no more than main.
- The glue example above shows no more than 5 raw token characters in a row. The glue fuzz of the last PR 710 re-check (a whole token, then runs of characters in and out of the token's alphabet and pieces of the token, split at random up to 50 characters, with stored events and approvals; 72,000 runs per seed) finds 0 cases worse than main on 4 seeds.

- Each input above shows no piece of 6 or more token characters, and no more than main.
- The every-split probe of the fourth PR 710 review (every escape kind, run length and split, with a stored event, an approval or the end at the split) finds 0 cases worse than main.
- The every-split fuzz and the random fuzz of the PR 710 reviews find 0 regressions against main and 0 lost characters on at least 3 seeds each.
- A check on about 4 MB of repository text with colour codes and escapes added finds no more false marks than main.
- A security review approves, with the argument above walked over the new code.
- `bun preflight` passes.

## Tests

1. "a token split by an escape that a delta break cuts leaves no raw piece", with the inputs above as its cases.
2. "a token split by a colour code with no final byte leaves no raw piece", with the digit case.
3. "glue after a whole token that the token does not hold stays", with the glue example.

## Depends on

Nothing. PR 710 closed unmerged. Issue 12 changes the same functions, so one writer can build both.

## Follow-up: a fixed `~` in the token

The window rule runs on each key of a stored value, so a prompt-injected agent cannot carry the token out as keys of 6 characters. But a token of 32 random bytes in base64url can hold a plain word ("output", "script") as a run of 6, and then the sink marks a field name or a command description. The runner now mints the token with a `~` at index 2, 7, ..., 42 (spec section 5.3), so each window holds a `~` and a word with no `~` never matches. The window rule on keys stays.
