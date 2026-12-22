# The data folder inside a folder the agent can write

Status: not built. A follow-up of issue 20 (PR 582).

The copy checks of issue 20 rest on one rule: the data folder stays outside every folder the agent can write (spec section 5.9, "The data folder stays outside every folder the agent can write"). The review of PR 582 found cases that break it today, and one that a later change could open. Spec: [the runner](../spec.md), section 5.9. Code: `runner/main.ts` (the `cwd` of a thread), `runner/launchd/paths.ts` (the data folder), `runner/drivers/claude/driver.ts` (`additionalDirectories`).

Severity: high if it happens. A prompt-injected agent could then write outside the folders that the owner gave it, with no approval.

## What

1. **A thread with no place folder.** It runs in the home folder (`place.folder ?? homedir()` in `runner/main.ts`). The data folder is `~/Library/Application Support/agents`, under it. The Bash sandbox lets the agent write in its working folder, so sandboxed Bash can swap `files` for a link, and write in the rest of the data folder (the store, the attachments, the runner binary). Pick a fix, for example a working folder of its own for such a thread, outside the data folder.
2. **A place folder that is the home folder, or any folder above the data folder** (`~/Library`, `~/Library/Application Support`). The same write. Refuse such a place folder, or keep the data folder out of the write rules of the sandbox. Check first whether a deny rule of Claude Code reaches the Bash sandbox.
3. **A later change that lets the agent write in the thread folder.** The live check of issue 20 showed that the Bash sandbox does not follow a link at `files`, but the file tools do: the Write tool wrote in the target of the link with no approval. So a write in `threads/<thread>` opens the swap of `files` again. Add a line to the spec rule, so a review catches such a change.
4. **The Write tool through a link made inside `files`.** Sandboxed Bash can make a link inside `files` (the live check of issue 20 did). Not tested: whether the Write tool then writes through that link, outside every folder of the agent, with no approval. Run one sandboxed Haiku run of 3 turns: make the link in Bash, write through it with the Write tool, and look where the file lands. If it lands outside, the fix belongs with item 3.

## Why

Items 1 and 2 happen today. In acceptEdits the file tools already write in the home folder with no approval, so for a thread in the home folder the swap adds the paths outside the home folder that the owner can write, such as a Homebrew prefix. In the default mode, the swap adds a write with no approval that the owner never saw.

## Acceptance check

- A thread with no place folder, or with a place folder above the data folder, cannot write in the data folder from sandboxed Bash or from the file tools with no approval.
- The live run of item 4 is in the pull request, with where the file landed.
- The spec rule names the cases that it covers.

## Tests

1. "a thread with no place folder cannot write in the data folder" (a unit test of the working folder or of the refusal, at the lowest level that proves it).

## Dependencies

Issue 20 (PR 582). Item 4 needs a real sandboxed Claude run, so it cannot run in the fake service.
