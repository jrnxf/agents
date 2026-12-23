# 18 — Read a `.git` entry the way git reads it

Status: open.

The walk in topOf accepts any `.git` entry: one in `/private/tmp` or `/Users/Shared`, an empty file, or a dangling link. Such an entry only narrows the top, so no thread reaches more. But it can sit below git's real top. Then a Changes row resolves from the wrong folder and shows "The file is gone."

1. Accept a `.git` folder only when git would accept it. `HEAD` must hold a valid ref (`ref: refs/…`, a link into `refs/`, or an object id), and `objects` and `refs` must exist under the common folder. This is what `is_git_directory` in git's `setup.c` checks.
2. Accept a `.git` file only when it is a regular file that starts with `gitdir: ` and names a folder that passes the same check. A relative path resolves from the file's folder. This is what `read_gitfile_gently` in `setup.c` checks.
3. Run no git. A repository can set a program in its config.
4. The other way is to have the runner send its top in the thread summary. That changes chat/protocol, so it is not the first choice.

Test: "a stray .git entry below the repository breaks a Changes row".
