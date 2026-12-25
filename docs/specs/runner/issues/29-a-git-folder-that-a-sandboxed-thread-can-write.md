# A git folder that a sandboxed thread can write

Status: case 1 and case 2 built. Found in security re-check 15 of the trust mark (PR 549). Not built in 549, which covers only the temp folder.

The trust rule (spec section 5.11, `canHoldMark` and `ownGit` in `runner/repositories/path.ts`) checks that each file of the git setup of a repository is the owner's alone. It does not ask which sandboxed thread can write that file. The Codex workspace-write preset (`autoPreset` in `runner/drivers/codex/driver.ts`) lets an agent write the folder of its thread, and guards only the `.git` at the top of that folder. Re-check 15 proved this live for the temp folder on the Mac (Codex 0.167.1) and on Linux (Codex 0.172.0). Fix B, a private temp folder for each Codex process, closes the temp folder for Codex. In the probe of 2026-12-23, `command/exec` with the new policy refused a `nested/.git/config` in another folder in `/tmp` on the Mac (Codex 0.167.1) and on Linux (Codex 0.172.0), and in the user temp folder on the Mac. It still wrote one in the private folder of the process. An agent that writes the config, a hook or a program of a repository makes git run it outside the sandbox: at the next `git status` of the owner, of the runner, or of a thread that runs with no sandbox. Two cases stay open after 549:

1. **A git folder below the folder of another thread.** A thread in `~/x` can write `~/x/sub/.git/config` of a repository nested in it, and a thread in `~/x/sub` then runs git there. The same holds for the git folder of a worktree, or the main checkout of a worktree, below the folder of another thread, outside the `.git` at its top. Built: the trust rule refuses such a repository (see "Case 1: built").
2. **A thread with no folder.** It runs in the home folder (`cwd: place.folder ?? homedir()` in `runner/main.ts`). With the workspace-write preset, its writable root is the home folder, so it may write the git folder of each repository in home, as Codex guards only `~/.git`. Proven live on 2026-12-24 on Linux (Codex 0.172.0) and macOS (Codex 0.167.1), with git 2.54.0, a throwaway home folder, Codex home and global git config, marker payloads only and no model call. `command/exec` with the runner's policy for such a thread wrote 8 of 8 plants in a repository in home (a hook, `core.fsmonitor`, `core.hooksPath` and `hook.<name>.command`, each with the thread policy and with `autoPreset`), and 8 of 8 other files in home (`.bashrc`, `.profile`, `.gitconfig`, `.config/git/config`, `.claude/settings.json`, `.ssh/authorized_keys`, a systemd user unit and a LaunchAgents plist). The trust rule still trusted each repository. The runner's own git calls ran no plant, but the owner's `git status`, `git checkout` and `git commit` ran each one. Built: in the auto mode, a Codex thread with no folder takes the read-only sandbox (`presetOf` in `runner/drivers/codex/driver.ts`, with `folderless` from `runner/main.ts`). On the fix, the same probe took its policy from the real driver: Codex refused 21 of 21 writes on Linux and on macOS (each plant, each file in home, each control and the private temp folder), and the owner's git ran no marker. Such a thread now writes no file, not even in its temp folder. It can still ask the owner to approve a command or a file change, once or for the rest of the session.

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

The fix of case 1 is in the trust rule (spec section 5.11). The rule refuses a repository when the folder of a thread that is not archived holds its git folder, its common git folder or the `.git` at the root of its work tree, outside the `.git` at the top of that folder. `threadFolders` and `writerOf` in `runner/repositories/thread-folders.ts` give the folders and the test. The refusal is `git_folder_exposed`. The security review of the first round added three cases:

- The rule compares each git path as the disk spells it. Git keeps the spelling of `--separate-git-dir=/A/sep.git`, and a macOS disk takes it for the folder `a`, so the plain compare of the strings missed it.
- The folder of the thread itself counts, also at `thread.create`. The agent of a thread in a bare repository (`x.git`) writes its config and hooks. Before, such a thread was accepted at its create and refused at its next turn. The refusal then says "This thread".
- A file, a hooks folder or a program that the config of the repository names (`include.path`, `core.hooksPath`, a command) counts too, and so does each link on the way to it, as the agent can swap a link in its folder. A hooks folder in the work tree of the repository counts as before, so `core.hooksPath=.husky` stays trusted: each git call of the runner that can run a hook sets `core.hooksPath=/dev/null`, which turns off the hooks of the hooks folder. A hook of the git config (`hook.<name>.command`, git 2.54) is not covered by it and still runs: a separate fix in the shared git wrappers covers it. An included file or a program in the work tree is refused, also for the thread itself. Its agent can rewrite the file after the check with any command, and the runner turns off only the hooks of the hooks folder, the file system monitor, maintenance and gc on each call (`SAFE_CONFIG`), plus diff programs, text conversion and filters in its read of the changes. Nothing skips includes. The code is not released yet: the owner confirms the name before the next release.

The same steps on the fix, with the network blocked: the trust rule refused thread B in variants 1 and 2 before the plant, as `git_folder_exposed` with the folder of A. In variant 3 it refused the repository at the check after the plant. The runner's read wrote no marker in any variant. The owner's own `git status` in the folder of B still ran the marker in each variant.

What stays open:

- The rule knows no history. After thread A is archived or deleted, the repository is trusted again, with what A changed. The owner's own git in a shell or an editor, and a later thread with no sandbox that runs git there, can then run it.
- A thread whose repository becomes exposed is refused at its next turn, not at the start of the other thread.
- A link on the way to a path that the config names counts only when it is on the path as the config spells it. A link that the owner made from a folder of the owner's to a link in the folder of a thread is not followed hop by hop.
- The test of the spelling runs only on a disk that takes a name in another case (macOS). It skips on Linux and in CI.
- Any word of a command of the repository config, quoted or not, that holds a `/` and does not start with `/` or `~/` refuses its own thread, as the rule reads that word as a path in the work tree. Examples: `alias.sync = !git fetch origin && git rebase origin/main`, `!open https://example.com/org/repo/pulls` and `!git log --date=format:%Y/%m/%d`. `!./scripts/lint.sh` is refused too, and rightly. git-lfs, nbstripout, husky v9 (`.husky/_`), difftastic, delta, the npm merge driver and a `~/` `sshCommand` stay trusted. Only the repository config counts: the rule reads git with no system and no global config (`git-config.ts:356-357`).
- Case 2: a plant that a thread with no folder made before the fix stays, and the owner's own git still runs it. A thread with no folder whose mode decides what it writes in the home folder stays open too: a Codex thread in the full-access mode, and a Claude or ACP thread, which have no sandbox of the system. Rule 5 of the thread tools still ranks a Codex thread with no folder in the auto mode as sandboxed. Spec section 5.11 lists both gaps.
- A follow-up: a Codex permission profile with each known nested `.git` as read-only. Codex 0.172.0 takes an exact path (`"sub/.git" = "read"`) and refuses a glob for anything but `deny`, and a `deny` glob blocked nothing in the probe. It would also guard the owner's own git for the known folders. It needs a new way to send the mode of each turn, and a check on Codex 0.167.1 and macOS.

## Acceptance

- Case 1: the live proof above, and the same steps on the fix, which refuse the thread in each variant that has two threads. Done.
- Case 1: a test that fails on the code before the fix. Done (`runner/repositories/list.test.ts`, "a git folder that another thread can write").
- Case 2: the live repro of step 2, a fix, and a test that fails on the code before the fix. Done (`runner/drivers/codex/driver.test.ts`, "a Codex thread with no folder takes the read-only sandbox in the auto mode").
- Spec section 5.11 no longer lists the writes of a Codex thread with no folder in the auto mode as not covered. It still lists the rule 5 rank of such a thread.
