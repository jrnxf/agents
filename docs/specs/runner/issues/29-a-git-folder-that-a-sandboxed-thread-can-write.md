# A git folder that a sandboxed thread can write

Status: open. Found in security re-check 15 of the trust mark (PR 549). Not built in 549, which covers only the temp folder.

The trust rule (spec section 5.11, `canHoldMark` and `ownGit` in `runner/repositories/path.ts`) checks that each file of the git setup of a repository is the owner's alone. It does not ask which sandboxed thread can write that file. The Codex workspace-write preset (`autoPreset` in `runner/drivers/codex/driver.ts`) lets an agent write the folder of its thread, and guards only the `.git` at the top of that folder. Re-check 15 proved this live for the temp folder on the Mac (Codex 0.167.1) and on Linux (Codex 0.172.0). Fix B, a private temp folder for each Codex process, closes the temp folder for Codex. In the probe of 2026-12-23, `command/exec` with the new policy refused a `nested/.git/config` in another folder in `/tmp` on the Mac (Codex 0.167.1) and on Linux (Codex 0.172.0), and in the user temp folder on the Mac. It still wrote one in the private folder of the process. An agent that writes the config, a hook or a program of a repository makes git run it outside the sandbox: at the next `git status` of the owner, of the runner, or of a thread that runs with no sandbox. Two cases stay open after 549:

1. **A git folder below the folder of another thread.** A thread in `~/x` can write `~/x/sub/.git/config` of a repository nested in it, and a thread in `~/x/sub` then runs git there. The same holds for the git folder of a worktree, or the main checkout of a worktree, below the folder of another thread, outside the `.git` at its top.
2. **A thread with no folder.** It runs in the home folder (`cwd: place.folder ?? homedir()` in `runner/main.ts`). With the workspace-write preset, its writable root is the home folder, so it may write the git folder of each repository in home, as Codex guards only `~/.git`. This case is not proven live yet.

Severity: high if the live repro of case 2 lands, as it reaches each repository of the owner. Case 1 needs a nested repository or a worktree below the folder of another thread.

## Order

1. **Start after 549 and 755 both merge.** Both pull requests hold `runner/main.ts`.
2. **First, a live repro of case 2.** A folderless Codex thread with the runner's preset plants a hook (or a `core.fsmonitor`) in a repository in the home folder, and a git call of the runner runs it. Use a throwaway home folder and a throwaway repository only. Record the Codex version, the preset and each command.
3. **Only then a plan.** It names the fix for each case, with data on what each one refuses.
4. **The kind of fix decides who decides.**
   - A fix that changes where a folderless thread runs (for example, an empty private folder in place of the home folder) is a product choice. It goes to the owner's morning page, with what comparable products do.
   - A fix only in the preset of `runner/drivers/codex/driver.ts` (for example, a read-only preset for a folderless thread) is reversible and can go ahead.

## A price from re-check 15

A check of case 1 in the trust rule needs no new data: `trusted()` in `runner/repositories/list.ts` holds the store, and `store.threads()` gives the folder of each thread. It is about 25 lines: `ownPath` gets the real folders of the threads that a trusted mark covers, and `ownGit` refuses a git folder or a common git folder inside one of them, outside its `.git`. It does not close case 2: a check that counts the home folder as a thread folder refuses each repository while any folderless thread exists. A check that leaves it out leaves case 2 open. So case 2 needs the fix of step 4 first.

## Acceptance

- The live repro of step 2, and the same steps after the fix, which refuse or run nothing.
- A test for each case that fails on the code before the fix.
- Spec section 5.11 no longer lists these cases as not covered.
