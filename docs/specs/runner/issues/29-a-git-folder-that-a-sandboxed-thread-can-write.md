# A git folder that a sandboxed thread can write

Status: case 1 built, case 2 open. Found in security re-check 15 of the trust mark (PR 549). Not built in 549, which covers only the temp folder.

The trust rule (spec section 5.11, `canHoldMark` and `ownGit` in `runner/repositories/path.ts`) checks that each file of the git setup of a repository is the owner's alone. It does not ask which sandboxed thread can write that file. The Codex workspace-write preset (`autoPreset` in `runner/drivers/codex/driver.ts`) lets an agent write the folder of its thread, and guards only the `.git` at the top of that folder. Re-check 15 proved this live for the temp folder on the Mac (Codex 0.167.1) and on Linux (Codex 0.172.0). Fix B, a private temp folder for each Codex process, closes the temp folder for Codex. In the probe of 2026-12-23, `command/exec` with the new policy refused a `nested/.git/config` in another folder in `/tmp` on the Mac (Codex 0.167.1) and on Linux (Codex 0.172.0), and in the user temp folder on the Mac. It still wrote one in the private folder of the process. An agent that writes the config, a hook or a program of a repository makes git run it outside the sandbox: at the next `git status` of the owner, of the runner, or of a thread that runs with no sandbox. Two cases stay open after 549:

1. **A git folder below the folder of another thread.** A thread in `~/x` can write `~/x/sub/.git/config` of a repository nested in it, and a thread in `~/x/sub` then runs git there. The same holds for the git folder of a worktree, or the main checkout of a worktree, below the folder of another thread, outside the `.git` at its top. Built: the trust rule refuses such a repository (see "Case 1: built").
2. **A thread with no folder.** It runs in the home folder (`cwd: place.folder ?? homedir()` in `runner/main.ts`). With the workspace-write preset, its writable root is the home folder, so it may write the git folder of each repository in home, as Codex guards only `~/.git`. This case is not proven live yet.

Severity: high if the live repro of case 2 lands, as it reaches each repository of the owner. Case 1 needs a nested repository or a worktree below the folder of another thread.

## Order

1. **Start after 549 and 755 both merge.** Both pull requests hold `runner/main.ts`.
2. **First, a live repro of case 2.** A folderless Codex thread with the runner's preset plants a hook (or a `core.fsmonitor`) in a repository in the home folder, and a git call of the runner runs it. Use a throwaway home folder and a throwaway repository only. Record the Codex version, the preset and each command.
3. **Only then a plan.** It names the fix for each case, with data on what each one refuses.
4. **The kind of fix decides who decides.**
   - A fix that changes where a folderless thread runs (for example, an empty private folder in place of the home folder) is a product choice. It goes to the owner's morning page, with what comparable products do.
   - A fix only in the preset of `runner/drivers/codex/driver.ts` (for example, a read-only preset for a folderless thread) is reversible and can go ahead.

## Case 1: built

The live proof, before the fix (Linux, Codex CLI 0.172.0, git 2.54.0, a throwaway home folder, Codex home and global git config, marker payloads only, no model call). The plant ran as `codex sandbox -c 'sandbox_mode="workspace-write"'` in the folder of thread A. The runner's exact `sandboxPolicy` sent to `command/exec` of a throwaway `codex app-server` gave the same result: the nested write passed and the write to the top `.git` failed.

| Variant | Plant, from the sandbox of thread A | Trust rule after the plant | The runner's read of the changes in the folder of thread B |
|---|---|---|---|
| 1. Nested repository: A in `x`, B in `x/sub` | `core.fsmonitor` in `x/sub/.git/config` | trusted | Marker written, outside the sandbox |
| 2. Worktree: B in `y/wt`, its main checkout `x/main` below A | `core.fsmonitor` in `x/main/.git/config` | trusted | Marker written |
| 3. One thread, a repository with a submodule | A copy of the git folder of the submodule with a `core.fsmonitor`, and `lib/.git` pointed to it | not trusted, but only at the next turn | Marker written in the same turn |

Variant 3 needs no second thread, and no trust rule can close it, as the read runs between two checks. PR 769 closed it in the runner's own read of the changes: that read now runs no command of the git config. After 769 the runner's read wrote no marker in any of the three variants.

The fix of case 1 is in the trust rule (spec section 5.11). The rule refuses a repository when the folder of another thread that is not archived holds its git folder, its common git folder or the `.git` at the root of its work tree, outside the `.git` at the top of that folder. `threadFolders` and `writerOf` in `runner/repositories/thread-folders.ts` give the folders and the test. The refusal is `git_folder_exposed`. The code is not released yet: the owner confirms the name before the next release.

The same steps on the fix, with the network blocked: the trust rule refused thread B in variants 1 and 2 before the plant, as `git_folder_exposed` with the folder of A. In variant 3 it refused the repository at the check after the plant. The runner's read wrote no marker in any variant. The owner's own `git status` in the folder of B still ran the marker in each variant.

What stays open:

- The rule knows no history. After thread A is archived or deleted, the repository is trusted again, with what A changed. The owner's own git in a shell or an editor, and a later thread with no sandbox that runs git there, can then run it.
- A thread whose repository becomes exposed is refused at its next turn, not at the start of the other thread.
- Case 2.
- A follow-up: a Codex permission profile with each known nested `.git` as read-only. Codex 0.172.0 takes an exact path (`"sub/.git" = "read"`) and refuses a glob for anything but `deny`, and a `deny` glob blocked nothing in the probe. It would also guard the owner's own git for the known folders. It needs a new way to send the mode of each turn, and a check on Codex 0.167.1 and macOS.

## Acceptance

- Case 1: the live proof above, and the same steps on the fix, which refuse the thread in each variant that has two threads. Done.
- Case 1: a test that fails on the code before the fix. Done (`runner/repositories/list.test.ts`, "a git folder that another thread can write").
- Case 2: the live repro of step 2, a fix, and a test that fails on the code before the fix.
- Spec section 5.11 no longer lists case 2 as not covered.
