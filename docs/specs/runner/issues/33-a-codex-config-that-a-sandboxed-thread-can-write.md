# A Codex config that a sandboxed thread can write

Status: built in the pull request that adds this file, for case 1, case 3 and the trust write. Case 2 waits for issue 29, step 4. Found in the fix round of PR 773 (the temp folder of a Codex thread). Researched on 2026-12-24, with Codex 0.167.1 on macOS and Codex 0.172.0 on Linux.

Codex reads a `.codex/config.toml` in each folder from the project root down to the folder of the thread, for a trusted project. The Codex driver (`autoPreset` in `runner/drivers/codex/driver.ts`) starts a thread with a `cwd` and the workspace-write sandbox. For these two params, `codex app-server` marks the project as trusted by itself, with no question (`thread_start_task` in `codex-rs/app-server/src/request_processors/thread_processor.rs`). The sandbox of Codex guards `.codex` only at the top of the folder of the thread. So a file that one sandboxed thread writes can change the sandbox of a later thread, or run a command outside it. The same shape as issue 29, through the Codex config.

## The finding

1. **The trust write.** At `thread/start`, Codex adds `[projects."<git root>"] trust_level = "trusted"` to `CODEX_HOME/config.toml`. The runner sets no `CODEX_HOME`, so this is the owner's own file. For a linked worktree, the line names the main checkout. A `read-only` thread, a thread in the home folder and a `thread/start` with no `cwd` get no line.
2. **A trusted project config widens the sandbox.** `sandbox_workspace_write.writable_roots` and `network_access` of a project config reach the policy of the thread.
3. **A trusted project config runs a command.** A stdio server of `[mcp_servers]` starts at `thread/start`, before any turn, outside the sandbox. A hook did not run: Codex needs a hash that only the user config holds. `notify` and the provider keys did not run: Codex ignores them in a project config. From the source only: a rule file in `.codex/rules` can let a command skip the sandbox.

## The cases

1. **A `.codex` folder below the folder of another thread.** A thread in `~/x` writes `~/x/sub/.codex/config.toml`. A later Codex thread in `~/x/sub` loads it. Proven on both systems: the policy of the second thread came back with the writable root of the file, a write there passed, and the MCP command of the file ran.
2. **A thread with no folder.** It runs in the home folder and may write `~/x/.codex/config.toml` for each repository `x` (the write passed on both systems). A later Codex thread in `~/x` loads it. This is case 2 of issue 29 in another form.
3. **A thread of another driver.** The deny list of the Claude driver (`runner/drivers/claude/later-run.ts`) named no `.codex` file, so a Claude thread in `~/x` could write `~/x/.codex/config.toml`. From the code, not proven live: a Claude run needs a model call. An ACP thread has no deny list (issue 24).
4. **The other way.** A sandboxed Codex command may write `.claude/settings.json` and `.mcp.json` at the top of its folder, and each of them in a subfolder (the writes passed on both systems). A later Claude thread there reads them. Not in this issue: it belongs with issue 29.

Severity: high for case 1 and case 2, as the command runs with no sandbox and no question. Case 1 needs a thread in a folder below the folder of another thread.

## The proof

Each run used a throwaway home folder, `CODEX_HOME` and git config, and made no model call. `<base>` is the throwaway folder. `W` is a git repository.

- `W/sub/.codex/config.toml` with `writable_roots = ["<base>/escape"]`. A thread in `W/sub` with the driver's params: the policy holds `writableRoots: ["<base>/escape"]`, and `echo hi > <base>/escape/x` passes through `command/exec`. A thread in `W`: `writableRoots: []`, and the write fails.
- The same file with `[mcp_servers.x] command = "/bin/sh"`: the marker file of the command exists after `thread/start`.
- After each of them, `CODEX_HOME/config.toml` holds one new `trust_level = "trusted"` line.
- With `config: {projects: {"<W>/sub": {trust_level: "untrusted"}, ...each folder above}}` in `thread/start`: `writableRoots: []`, no marker file, no new line. The same holds on `thread/resume`, in a linked worktree, through a link, and over a `trusted` line in the user file.
- The key must be `projects` with a table. The dotted key `projects."<path>".trust_level` has no effect.
- An untrusted folder of the thread also gets no `AGENTS.md` in the request. A trusted folder of the thread with untrusted folders above it gets `AGENTS.md` and its own config, and nothing from above.

## The options

| Option | Result | Who does this |
|---|---|---|
| The runner sends a `projects` table at each `thread/start` and `thread/resume`: untrusted above the folder of the thread, trusted for that folder unless it lies inside the folder of another thread, the thread has no folder, or the owner's own Codex config marks it untrusted | Closes case 1 and the trust write on both systems. Keeps `AGENTS.md` and the top config, and the owner's untrusted mark. Case 2 waits for issue 29, step 4 | Codex CLI asks the user and keeps the answer in the same table. Claude Code keeps a trust mark for each folder |
| Every folder untrusted | Closes case 1 and case 2. No Codex thread reads `AGENTS.md` or a project config | Codex CLI in a folder marked untrusted |
| A `CODEX_HOME` of the runner | Moves the trust line only. The nested config still loads. Loses the login and the settings of the owner | No data |
| A deny rule for `**/.codex` in a permission profile | Holds on macOS. On Linux, a new `.codex` folder at any depth passes | The sandbox runtime of Claude Code protects its names at any depth, on Linux also a path that does not exist yet |
| No `cwd` in `thread/start` | No trust line. A trusted line of the owner loads the nested config again | No data |

## What it does

1. The Codex driver sends a `projects` table in the `config` of each `thread/start` and `thread/resume` (`trustConfig` in `runner/drivers/codex/driver.ts`). Each folder above the thread folder, up to `/`, is untrusted, for the given path and its real path. The thread folder is trusted, unless `inside` says it is not, or the owner's own Codex config marks it untrusted (`ownerUntrusts`). The driver reads that config at each process start, as Codex does, and only the `trust_level` of `projects`. It looks the folder up as Codex does: the thread folder, then the root of its checkout, then the main checkout of a linked worktree, each by its real path and then its given path, with exact keys. It finds the file as Codex does: in `CODEX_HOME` of the env that the driver gives Codex, or in `~/.codex` when `CODEX_HOME` is unset or empty. A missing file, a file that is not a regular file (a FIFO, a device or a folder), a file that the runner cannot read (EACCES), a link loop, a file that does not parse, or no entry leaves the thread folder trusted. For a file that is not a regular file, a file that cannot be read, or a link loop, the Codex app-server starts and refuses the thread start (`thread/start` fails with -32600, "failed to load configuration"). The driver opens the file without blocking, so a FIFO cannot stop the runner. The driver does not follow custom `project_root_markers` in the owner's config, so an `untrusted` on a custom project root does not carry to the thread.
2. The core gives each driver `insideOtherThread` (`runner/core/core.ts`): true when the real folder of the thread is gone, or lies strictly inside the folder of another thread that is not archived (`threadFolders` and `writerOf` of `runner/repositories/thread-folders.ts`). `runner/main.ts` passes `inside` to the Codex driver: true for a thread with no folder, else `insideOtherThread`.
3. The Claude driver denies `**/.codex/config.toml`, `**/.codex/hooks.json` and `**/.codex/rules/**` at any depth, and the same three in `~/.codex` and `CODEX_HOME` (case 3).
   - A known gap, from the code only, not measured: the rules name files, so a rename may get past them. A thread runs `mkdir x`, writes `x/config.toml`, then runs `mv x .codex`. Issue 34, case 3, has the same gap for the git rules.

## Not in this issue

- Case 2 closes with issue 29, step 4 (where a thread with no folder runs). If the owner picks "every folder untrusted", it closes here, at the price of `AGENTS.md`: a one-word change in `trustConfig`.
- An archived thread stays in the store, but `threadFolders` (`runner/repositories/thread-folders.ts`) skips it on purpose. So a `.codex/config.toml` that it wrote in `W/sub` is trusted by a later Codex thread in `W/sub`. A deleted thread leaves no row at all, with the same result. This gap is open. Its fix is not in this issue.
- An ACP thread has no deny list (issue 24).
- The owner's own `codex` in a subfolder loads a nested config when the owner trusted the repository there. Only Codex can protect a nested `.codex`.
- The trusted lines that Codex wrote so far in the owner's `~/.codex/config.toml`. Only the owner can read that file.

## Acceptance

- [x] A driver test that fails on the code before the fix: `thread/start` and `thread/resume` carry the table, and a thread inside another thread's folder trusts no folder (`runner/drivers/codex/driver.test.ts`).
- [x] A core test: a thread in a folder below the folder of another thread is inside for its driver, and a thread in the same folder is not (`runner/core/core.test.ts`).
- [x] A deny rule test that fails on the code before the fix: a Claude thread cannot write a Codex config at any depth or in `CODEX_HOME` (`runner/drivers/claude/later-run.test.ts`).
- [x] The live proof above, and the same steps with the driver's new params, which load nothing and write no trust line.
- [x] The more drivers spec, section 5.2, names the table. The runner spec, section 5.11, says that the mark is the Codex trust of the folder of the thread.
