# 18 — Read a `.git` entry the way git reads it

Status: open.

The walk in topOf accepts any `.git` entry: an empty file, a dangling link, or a folder that git would not read. Such an entry can sit below git's real top. Then a Changes row resolves from the wrong folder. It shows "The file is gone.", or it opens a different file of the thread at the joined path.

A `.git` entry above the thread folder can also widen the top. Anyone can add one to `/private/tmp` or `/Users/Shared` (mode 1777). So topOf widens above the thread folder only when no folder from the folder with `.git` down to the thread folder, both included, is writable by group or others or has the sticky bit. Else the top is the thread folder. An owner check would not help, because the agent runs as the owner. OpenSSH refuses a key file in a similar way when `StrictModes` is on: `safe_path` in `misc.c` refuses the file when it or a folder above it, up to the home folder, has a group or other write bit (`022`), or an owner that is not the user or a system account such as root (`platform_sys_dir_uid`). OpenSSH does not check the sticky bit. An agent that can write a folder above its thread folder that only the owner can write, such as the parent folder of its project, still widens the top. The sandbox write rules of the runner decide whether it can.

The runner takes its top from `git rev-parse --show-toplevel`, which reads `core.worktree`. Each case below only narrows the top:

- A bare dotfiles repository with `core.worktree` set to `~` and no `.git` in `~`: git finds no repository, and the thread has no Changes rows. With `GIT_DIR` in the runner's environment, git's top is `~`, the walk finds no `.git`, and every row resolves from the wrong folder.
- A `.git` folder whose `core.worktree` names a folder above it: git's top is above the walk's folder, so each row resolves from the wrong folder.

With a line, `openInEditor` sends the scheme URL through `shell.openExternal`, so LaunchServices picks the app again and does not use `appPath`. The window is milliseconds long, and an app that registers the scheme already gets every link of that scheme.

1. Accept a `.git` folder only when git would accept it. `HEAD` must hold a valid ref (`ref: refs/…`, a link into `refs/`, or an object id), and `objects` and `refs` must exist under the common folder. This is what `is_git_directory` in git's `setup.c` checks.
2. Accept a `.git` file only when it is a regular file that starts with `gitdir: ` and names a folder that passes the same check. A relative path resolves from the file's folder. This is what `read_gitfile_gently` in `setup.c` checks.
3. Run no git. A repository can set a program in its config.
4. The other way is to have the runner send its top in the thread summary. That changes chat/protocol, so it is not the first choice.

Test: "a stray .git entry below the repository breaks a Changes row".
