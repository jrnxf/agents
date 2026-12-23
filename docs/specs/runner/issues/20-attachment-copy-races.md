# Attachment copy races

Status: built in PR 582. The live check found that the sandbox refuses the swap of `files`, so item 1 ships no code. The pull request holds the three answers and two follow-ups.

The review of PR 582 changed item 2. The check reads the real path of the open folder from its descriptor, in place of an inode compare. A volume with no clones (HFS+) gets a plain copy that keeps the same guards, and a copy that the system refuses logs its errno and goes with no path. The follow-ups are issues 21, 22 and 23.

A follow-up of issue 10. The re-review of the Claude attachments pull request (PR 560) found two races that the pull request left open, and two small faults. Spec: [the runner](../spec.md), section 5.9. Code: `runner/drivers/claude/driver.ts`, `runner/attachments/copies.ts`.

## What

1. The `files` folder can be swapped before the spawn.
   - `filesFolder()` in `driver.ts` (lines 511 to 523) calls `lstatSync(files).isDirectory()`. It runs before `beforeQuery` and before the process spawn. That gap lasts tens to hundreds of ms.
   - An agent that was prompt-injected could start a background loop in its sandboxed Bash. The loop could put a link to the home folder at `files` in that gap. Claude Code might then get write access there through `additionalDirectories`.
   - Three facts are not known. The sandbox may or may not let the agent remove and make `files`. Claude Code may or may not resolve a link when it builds its sandbox rules. A sandboxed background process may or may not outlive a turn.
   - Run one live sandboxed run that answers those three. If all three hold, the fix is a root folder that the agent cannot swap. If a root folder is not possible, check the real path right before the spawn, as a stopgap that narrows the gap but does not close it.
2. The copy race in `copies.ts`.
   - An agent that swaps `files/<hex>` between a folder and a link lands a copy outside in about 0.5% of tries. The measure was 472 of about 88,000.
   - The harm is small. The race makes one new file with the owner's name and the owner's bytes. `COPYFILE_EXCL` blocks an overwrite.
   - Fix: open `files/<hex>` with `O_DIRECTORY | O_NOFOLLOW`. Compare its inode with `fstat`. Then copy with `fclonefileat` or with `openat`, through `bun:ffi`. Bun has no `openat`.
   - A staging folder plus `rename` does not help. The agent can swap the target folder as well.
3. A racing agent fails its own turns.
   - `realpath` (line 117) and `copyFile` (line 166) throw ENOENT, ENOTDIR or EINVAL when the agent swaps the folder at the wrong moment. The turn then fails.
   - Catch these three codes in both places. Return `path: null`, as the code does for a file or a link in the place of the folder.
4. Two refusal texts name only "control character".
   - `runner/thread/host.ts`, line 511, and `platform/http/routes/attachments.ts`, line 92.
   - The check is `nameBreaksLine`, which also refuses a line separator and a bidi control. Change both texts to "control character, line separator or bidi control".
   - Spec section 5.9 (line 374) says "no control character" for the same rule. Make it match.

## Why

Item 1 is the one that can matter. If the three unknown facts all hold, a prompt-injected agent could write outside its own folder. Item 2 can only add one file with known bytes, so it is a small harm. Items 3 and 4 remove a failed turn and a text that is wrong.

## Acceptance check

- One live sandboxed run answers the three questions of item 1. The answer is in the pull request.
- If they hold: the agent cannot make `files` point outside the data folder between the check and the spawn. If a stopgap ships instead, the pull request says so.
- A test that swaps `files/<hex>` between a folder and a link, 10,000 times, lands no copy outside the data folder.
- A swap of the folder during a copy gives `path: null` and no thrown error.
- Both refusal texts and the spec line say "control character, line separator or bidi control".
- `bun preflight` passes.

## Tests

1. "a swap of the copy folder between a folder and a link never lands a copy outside"
2. "a copy folder that vanishes during a copy gives path null"

Item 4 needs no test. It changes text only.

## Dependencies

Issue 10 (PR 560, on main). Item 1 needs a real sandboxed Claude run, so it cannot run in the fake service.
