# Race-free change counts

Status: not built. A follow-up of the git config guard (the PR that adds `SAFE_CONFIG` to `runner/thread/changes.ts`).

The runner reads the changes of a place with porcelain git commands: `git diff --raw --numstat <rev>` against the work tree, `git diff --no-index --numstat` for a file that is out of the index, and `git ls-files --others`. A porcelain diff against the work tree hashes each file whose stat changed, and that hash runs the clean filter of the file (and `process` drivers). The agent can write `.git/config` and `.gitattributes`, so it can name a filter driver that runs any program as the runner. Spec: [the thread protocol](../../thread-protocol/spec.md), the section on the changes of the place. Code: `readChanges`, `countAgainstBlob` and `countAll` in `runner/thread/changes.ts`.

The guard closes most of this. It lists the filter drivers of each config scope, then passes each one blanked (`clean=`, `smudge=`, `process=`, `required=false`) to the reads through `GIT_CONFIG_COUNT` keys. They are keys of the environment, not `-c` arguments, because git splits a `-c` argument at the first `=`: a driver named `x=y` kept its clean filter under `-c`. It also turns off hooks, fsmonitor, the lazy fetch of a missing object and the trace2 targets, and adds `--ignore-submodules=dirty`. One race stays: the list and the reads are separate git calls, so an agent that rewrites `.git/config` and `.gitattributes` in a loop can add a driver between them.

Severity: high where the agent can write a config file that git reads: the `.git/config` of a repository below the folder of another Codex thread, or in the home folder of a Codex thread with no folder (issue 29), a `config.worktree`, or the global config. Measured: an agent that turns a driver on and off in a loop won 19 to 50 of 100 reads in two setups (a `cp`/`mv` swap of the config: 19, 29 and 45; a rewrite with a half-period of 0, 2 and 5ms: 38, 44 and 50), and its first win came by read 5. A read runs after each tool result (at most once in 500ms) and at each change in the work tree.

## What

Read the changes with commands that never run a configured program, so no list step and no race exist.

1. Marks: a plain swap to plumbing is not enough. Measured with git 2.54: `git diff-index --raw <rev>` with no `--cached` runs the clean filter of a racily clean entry (a file with the same timestamp second as the index write), as the porcelain diff does. An agent can make such entries at will. It runs no filter for an entry whose stat changed, which shows with the null object id. So the runner must find the changed files without git reading the work tree. One way to probe in the build:
   - `git diff-index --cached -z <rev>` for HEAD against the index (reads no work-tree file).
   - `git ls-files --stage --debug -z` for the object id and stat data of each index entry (prints the index, reads no work-tree file).
   - The runner compares the stat of each work-tree file with the index itself, and treats a racy or changed entry as a candidate.
2. Counts: the runner counts lines itself for every row.
   - It reads the old blob with one `git --no-lazy-fetch cat-file --batch` process per read. `cat-file` with no `--filters` and no `--textconv` runs no driver. Without `--no-lazy-fetch` it still fetches a missing object of a partial clone, and that fetch runs the `uploadpack` or `core.sshCommand` of the config. `SAFE_CONFIG` passes the flag.
   - It reads the work-tree file from disk, as `countFile` does today.
   - It compares the two in the runner with a maintained line-diff library (pick one in the build, for example `diff` on npm, after a check that its counts match `git diff --numstat` on a sample of real repositories).
   - A row with the null id whose bytes equal the blob is not a change, and the runner drops it.
3. Remove `git diff --no-index` and the driver list step. Keep `SAFE_CONFIG` on every call as a second wall.
4. Keep `git ls-files --others --exclude-standard` and `git check-ignore`. Measured with git 2.54: neither runs a filter. Without the guard, `ls-files --others` runs fsmonitor, and `SAFE_CONFIG` turns that off.

## Costs and open questions

- End-of-line conversion: with `core.autocrlf` or `text=auto`, the work-tree bytes and the blob differ, so each line of a CRLF file would count as changed. The runner can read the `text` and `eol` attributes with `git check-attr` (runs no program) and normalize before the compare. Decide in the build.
- git-lfs files: the blob is a pointer, so an LFS file whose stat changed counts as changed. The guard has the same cost today.
- Count drift: a JS line diff may give counts that differ from git's xdiff on large files. Measure on real repositories and state the drift in the PR.
- Config isolation does not close the race. Measured with git 2.54: `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` stop a driver in the global file, but not one in a file that `.git/config` includes or in `config.worktree`, and the agent writes both. It costs the owner's `core.excludesFile` (a file that it ignores then shows as untracked), and git reads `safe.directory` only from the global and system config and the command line, so a repository owned by another user would fail unless the runner passes `-c safe.directory=<path>`. The default `~/.config/git/ignore` is still read, and the time of a diff did not change. The guard does not use it.
- Partial clones: with `--no-lazy-fetch`, a read of a partial clone that lacks an old blob gets no list. `readChanges` rejects, and the watch keeps the last list. Before the guard, git fetched the blob.
- Speed: one `cat-file --batch` process replaces one `diff --no-index` process per file, so a read with many changed files is likely faster. Not measured.
- Comparable products: not checked. Check how VS Code's git view and GitHub Desktop read changes (both are believed to use `git status`, which runs filters), and cite the result in the PR.

## Why

The guard narrows the hole but leaves a race. Any design that lists drivers and then calls a porcelain command keeps a race, because git reads the config again at each start. Only commands that never run a driver close it for good.

Why not now: it replaces the count path of every read, and it needs a choice of line-diff library and an end-of-line rule. That is a lasting design choice for the owner.

## Acceptance check

- A test plants a local filter driver, a `.gitattributes` line that uses it, an fsmonitor script and a submodule with its own filter, then rewrites the config in a loop during reads. No marker file of any planted program appears.
- The marks and counts match `git diff --numstat` on a sample of real repositories, with any drift stated.
- A CRLF file under `text=auto` with no real edit shows no change.
- A file whose stat changed with no content change shows no row.
- A racily clean entry runs no filter.
