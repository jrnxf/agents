# Task list: M4, the coding agent

Plan: `tasks/plan.md`, section "M4". Spec: `docs/specs/m4-coding-agent.md` ("M4 6.5" means section 6.5 of it). Runbook: `tasks/coordinator.md`.

Each task: the test first, then the code. Each task ends with its verify command and `bun run check`. A task that touches Podman also ends with `bun run test:sandbox`. "Criteria" are the success criteria of M4 section 11. Models and effort come from runbook section 2. Sonnet 5.5 runs at its default effort. Opus 5.5 runs at high. Fable 5.2 runs at medium, never high (owner, 2026-12-01). Minutes are agent wall-clock minutes from M4 section 16.

A task changes about five files at most.

"The development machine" is the machine of the build. "The host" is the machine where the service runs in production.

## Gates

- [x] **Picks: D1 to D8, and the assumptions B1 to B11**
  Done on 2026-11-30. No correction to B1 to B11.
- [x] **C8 on the host**
  Done on 2026-11-30 (M4 3.1).
- [x] **Host size: room for 4 live sandboxes**
  Done on 2026-11-30: 9 processors, 12 GiB, a 48 GiB disk.
- [x] **C5 on Linux**
  Dropped by the owner on 2026-11-30.
- [x] **G1: Podman on the development machine**
  Who: the owner, in the configuration repository of the machines. Model: none. Blocks: T02, T03, T04, T05, T12, C10.
  Acceptance:
  - The machine has Podman and `uidmap`, a sub-id range for the build account inside the 65 536 ids that the container maps, and linger for the account. Today the range is `100000:65536`, outside the map.
  - The steps match those of the host role.
  Verify: the change is merged and deployed.
  Result (2026-11-30): Podman 5.4.2, `newuidmap` and `newgidmap`, the sub-id range `31000:34534` (inside the map of 65 536 ids), and linger on. The sandbox check of this machine and the Podman sandbox, image and command wrapper tasks ran on it.
- [x] **G2: C8 on the development machine**
  Who: this coordinator. Model: `claude-sonnet-5-5` for the record. Depends: G1. Minutes: 9.
  Acceptance:
  - `scripts/checks/m4/c8-host-sandbox.sh` passes every probe as the build account, with no sudo.
  - The plan records the facts that differ from the host: storage driver, cgroup controllers, the time of one exec.
  Verify: the report of the script.
  Result (2026-11-30): Podman 5.4.2, crun 1.21, cgroup v2 with the systemd manager, rootless. The script took 57 s. Every probe passed except the cgroup probe:
  - Same as the host: the overlay storage driver, the cpu, memory and pids controllers, and the run of one exec in 129 ms.
  - Different: the container storage is on ext4 in an unprivileged LXC, with a sub-uid range of 34534 ids. The root of a container maps to host uid 31999.
  - The cgroup probe failed: the container monitor stays in the cgroup of its starter. Here the starter is an agent session inside the user manager of the account. On the host the starter was a login session outside the user manager, and the probe passed. So rootless Podman seems to keep the monitor in a cgroup that the account owns. No source confirms this rule yet. Two runs match it. The probe matters only to the service, so it does not block `test:sandbox`. The service is a system unit (`docs/host.md`), and no probe has run from one, so the M4 checkpoint now checks S7 on the host.
  - The machine has no `/dev/net/tun`, so the default rootless network (pasta) fails. `--network none` works, and so does `--network host`. The image task builds the image with `--network host` here.
- [x] **G3: the development machine runs `bun run check`**
  Who: the owner gave the go for each install. Model: none. Blocks: every task.
  Result (2026-11-30): Bun 1.4.4, PostgreSQL 17.10 (`initdb`, `pg_ctl`), `bun install` done, Chromium for Playwright 1.65.1 installed. Typecheck, lint, 1058 unit tests and 180 browser tests pass.
  Two repository flaws showed only on Linux, each fixed in its own commit:
  - The leak check matched the temp folder `/tmp` inside the invented path `/home/user/tmp`, so 18 fixture tests failed. It now matches a local folder only as whole path parts.
  - The api object kept the global `fetch` of its import, so the feed test failed when another test file imported the client first. It now reads `fetch` at each call.
  One fact of the machine: an agent wrapper that puts a Nix `alsa-lib` on `LD_LIBRARY_PATH` stops Chromium from starting (a glibc mismatch). Run `bun run test:e2e` with that entry removed.
- [ ] **C9: the scope of the GitHub token (S9)**
  Who: the owner makes the token and the ruleset, then runs `scripts/checks/m4/c9-github-token.sh`. Blocks: T13 to T16.
  Verify: the report of the script. Result in M4 3.1. If a ruleset cannot close the default branch, branch protection is the fallback.

## sandbox

- [x] **T01: The `Sandbox` interface and the fake sandbox**
  Spec: M4 6.2, 10. Model: `claude-opus-5-5`. Depends: G3. Minutes: 23.
  Files: `platform/sandbox/types.ts`, `platform/sandbox/fake.ts`, `platform/sandbox/fake.test.ts`, `platform/sandbox/index.ts`.
  Acceptance:
  - The interface has the calls of M4 6.2: `create`, `start`, `stop`, `exec`, `status`, `kill`, `readFile`, `writeFile`, `copyVolume`, `remove`, `list`.
  - The fake keeps files in memory, plays scripted command results, and can play each state of `status`: running, ended, lost.
  - No other module starts Podman. A lint rule or a test fails on a `podman` call outside `platform/sandbox/podman*`.
  Verify: `bun test platform/sandbox`.
  Done: no `fake.test.ts`, because `docs/testing.md` forbids a test of a fake. T02 adds one contract suite that runs against Podman in `test:sandbox` and against the fake in `bun test`. `status` has a fourth state, `none`, for the row "no record at all" of M4 6.5. The lint rule is `no-restricted-syntax` in `eslint.config.js`.

- [x] **T02: The Podman sandbox and `test:sandbox`**
  Spec: M4 6.1, 6.2, 6.9, 10. Facts: F9, F17 to F21 (read them again first). Criteria: 29, 31. Model: `claude-opus-5-5`. Depends: T01, G2. Minutes: 35.
  Files: `platform/sandbox/podman.ts`, `platform/sandbox/podman.sandbox.ts`, `package.json`, `tests/support/sandbox.ts`.
  Acceptance:
  - `create` runs the container with the flags of 6.1: read-only image, one volume at `/work`, a tmpfs `/tmp`, not root, no capability, `no-new-privileges`, `--network none`, memory with no swap, processors, processes. The name and the volume are `agents-run-<run id>`.
  - `readFile` and `writeFile` move bytes through standard input and output of an exec, never through a host path.
  - `bun run test:sandbox` runs the probes from inside a real container: no env of the service, no host file outside the volume, no env of the `claude` child (29). A command over the memory limit dies and the container lives. A fork loop stops at the process limit (31).
  - `test:sandbox` is not part of `bun run check`.
  Verify: `bun run test:sandbox`.
  Done (2026-11-30): `bun run test:sandbox` passes on the development machine, 10 tests in 11 s, against `debian:13-slim`. The contract suite in `tests/support/sandbox.ts` runs against Podman there and against the fake in `platform/sandbox/contract.test.ts`. A removed `--http-proxy=false` made the env probe fail, so the probe can fail.
  - Podman passes its own proxy variables into a container by default, and copies the name of the host account into `/etc/passwd`. `create` turns off both.
  - `exec` already runs the command detached under `timeout`, with the record of 6.5. T04 moves the wrapper into `exec-wrapper.sh` and adds the probes 32 and 39.
  - The volume keeps its image in a label, so `copyVolume` and a `status` of a stopped run use a throwaway container on the volume.
  - The criterion-1 guard in `tests/definition.test.ts` now counts a `.sandbox.ts` file as a test.

- [x] **T03: The image and `sandbox:build`**
  Spec: M4 7, 8 (installed tools), 9. Model: `claude-sonnet-5-5`. Depends: T02. Minutes: 9.
  Files: `sandbox/Containerfile`, `package.json`, `docs/host.md`.
  Acceptance:
  - Debian 13 slim with git, ripgrep, Bun, Node and `build-essential`, each at a pinned version.
  - The build uses `--network host` and `-o APT::Sandbox::User=root` (C8). It writes a label with the list of installed tools and their versions. The service reads it in T21 (plan decision M4-P4).
  - A run fails at its start with kind `start` and the command to copy when the image is absent.
  - `docs/host.md` lists Podman, `uidmap`, the sub-id range, linger and the image build.
  Verify: `bun run sandbox:build`, then `podman image inspect` shows the label.
  Done (2026-11-30): `bun run sandbox:build` builds `agents-sandbox:1` on the development machine in 31 s, with a size of 793 MB. `podman image inspect` shows the label `agents.tools`. `bun run test:sandbox` passes against the image, 13 tests in 10 to 15 s, and it takes no other image now.
  - Pins: Debian `13.8-slim` by digest, the Debian package index of 2026-11-30 on `snapshot.debian.org` (git 2.47.3, ripgrep 14.1.1, `build-essential` 12.12), Bun 1.4.3 and Node 26.13.1. Bun is the version of `package.json`, so a run and the checks use the same one (1.4.5 is the latest). Node 26 is the active LTS line. The build checks both downloads against the checksums of their release pages.
  - The build also takes the 3 Debian security updates that are newer than the base image.
  - The label is a JSON object of each tool and its version, made from the same values as the install. A probe compares it with the versions inside a container.
  - The caches of Bun and npm are on the volume, because the home folder is in memory.
  - `create` fails with the code `no_image` and the command to copy, before it makes a volume. The failed run of kind `start` comes with the executor (T09), which does not call `create` yet.
  - Two gaps outside this task: the image has no Python, which a Node package that compiles with `node-gyp` needs, and it sets no git user, which a commit in a sandbox needs.
  - The fork loop probe of T02 left its `sleep` processes running. Its own commit fixes it.

- [x] **T04: Detached exec, the time limit, status and kill**
  Spec: M4 6.5, 6.9. Decision: D11. Criteria: 32, 39. Model: `claude-opus-5-5`. Depends: T03. Minutes: 35.
  Files: `platform/sandbox/podman.ts`, `platform/sandbox/exec-wrapper.sh`, `platform/sandbox/podman.sandbox.ts`, `platform/sandbox/fake.ts`.
  Acceptance:
  - `exec` starts the command detached in a wrapper that enforces the time limit and writes the output, the process id and at the end the exit code under `/work/logs/<callId>`.
  - `status` reads those files: running, ended with a code, or lost. `kill` stops one command, or every command of the run.
  - Probes: a command over its limit ends as a result that says so (32). A command ends its work after its starter process was killed (39, C8).
  Verify: `bun run test:sandbox` and `bun test platform/sandbox`.
  Done (2026-11-30): `bun run test:sandbox` passes on the development machine, 19 tests in 23 to 25 s, 6 rounds in a row. `bun test platform/sandbox` passes 7 tests.
  - `exec-wrapper.sh` writes and reads the record. `podman.ts` gives its text to `sh -c`, so a change needs no image build.
  - An ended command now gives `timedOut` and `durationMs`. A command is timed out when its code is 137 and the clock is past the limit, because a memory kill and an owner kill also give 137.
  - A wrapper leads its own session, so a kill and the time limit also end a process under a nested `timeout`. A kill stops every process before it kills the first one: without that, a killed shell ran its next command and ended with code 0.
  - A process that calls `setsid` survives the kill of its command. The kill of every command ends it.
  - At the process limit no script in the sandbox can start a process. A kill, and a status that an exec cannot give, run in a second container that joins the processes by the path of the namespace. `--pid=container:` was not usable, because it starts a stopped container. A new `exec` still fails at the limit.
  - A status gives at most the first 128 KiB and the last 256 KiB of the log, so a flood cannot fill the memory of the service. For the live output task: past that size only the end of the output moves.
  - For the recovery task: a `lost` command has no duration. Nothing records when the host stopped, so the "about N s" of M4 6.5 has no source yet.

- [x] **T05: The egress proxy**
  Spec: M4 6.8. Decision: D13. Criterion: 30. Model: `claude-opus-5-5`. Depends: T04. Minutes: 35.
  Files: `platform/sandbox/egress.ts`, `platform/sandbox/egress.test.ts`, `platform/sandbox/podman.sandbox.ts`, `docs/decisions/0002-egress-proxy.md`.
  Acceptance:
  - First, a check of tinyproxy, Squid and Envoy against the four needs of 6.8. The decision record gives the result for each, with its source. A stock proxy wins if it meets all four. Else the service runs its own `CONNECT` proxy that reuses `platform/tools/address-guard.ts`.
  - `CONNECT` to port 443 only, to a host on the list of the agent. The proxy resolves the name and refuses a private, loopback or link-local address. One log line for each connection.
  - Probes: no connection to the loopback of the host, to a private address, or to a public host off the list. A listed host works (30).
  Verify: `bun test platform/sandbox/egress.test.ts` and `bun run test:sandbox`.
  - Decision record done (`docs/decisions/0002-egress-proxy.md`): Envoy wins, the only stock proxy that meets all four needs. The proxy code waits on the command wrapper task.
  Done (2026-11-30): `bun test platform/sandbox/egress.test.ts` passes 6 tests. `bun run test:sandbox` passes 21 tests in 27 to 32 s. The unit tests of `bun run check` pass 1073. One browser test of the Schedule screen fails, on `build/m4` too, outside this task.
  - Envoy runs in a rootless Podman container for each run, from the official 1.40.2 image pinned by digest, not as a host binary. The host needs no install. The container outlives a restart of the service, as the sandbox does. A start takes about 200 ms, and each proxy uses about 14.5 MB.
  - The sandbox keeps `--network none`. It mounts the socket folder read-only, and `socat` (new in the image, pinned) relays `127.0.0.1:3128` to the socket. `HTTPS_PROXY`, `https_proxy` and `NODE_USE_ENV_PROXY=1` point at it. An empty list gives no proxy, no mount and no relay.
  - Envoy does not turn an IPv4-mapped address into IPv4 before its filter, so the range `::ffff:0:0/96` must stay. A probe covers it.
  - The change touches 11 files, not about 5.
  - For T09: call `egress.start` before the sandbox create or start, `egress.stop` at a wait, and `egress.remove` after the sandbox remove. The egress folder of a run must exist before its sandbox starts again after a reboot. No task copies the proxy log lines into the transcript yet (spec 6.8).
  - For T11: the sweeper must also remove `agents-egress-*` containers and egress folders. For T12: a retry with a copied volume needs a new proxy for the new run.
  - A command in the sandbox runs as the same user as the relay, so it can kill the relay. That breaks egress only for its own run.

### Checkpoint: sandbox
- [x] `bun run check` and `bun run test:sandbox` pass. `/code-review` on the module diff, findings fixed. Minutes: 22.
  Result (2026-11-30): the review found 10 problems, all fixed. 1084 unit tests, 180 browser tests and 26 sandbox tests pass.
  - The egress list refuses IP addresses, and an empty list stops the proxy of an earlier start. A damaged line of the proxy log is skipped.
  - The fake resolves paths under `/work` as Podman does, and a fake copy gets its own command records, with each running command lost.
  - A write to a folder fails. The throwaway containers start from the image of the run's container.
  - For the retry task: a copy from a run whose container is gone still uses the volume label. If that image is gone, the copy fails. Closing this needs an image argument on `copyVolume`.
  - The host doc asks to check that no account has an id in the sub-id range of the service account.
  - A browser test of the Schedule screen failed on two skip toasts. The toast of a skip now closes when the skip is taken back. That fix has its own commit.

## workspace

- [x] **T06: `workspace`, `limits.maxMinutes`, `result.url`, `ToolContext.sandbox`, the workspace table**
  Spec: M4 6.4, 7, 9. Model: `claude-sonnet-5-5`. Depends: T01. Minutes: 9.
  Files: `platform/define/agent.ts`, `platform/define/tool.ts`, `platform/define/agent.test.ts`, `platform/db/migrations/0020_workspaces.sql`, `platform/db/workspaces.ts`.
  Acceptance:
  - `workspace` is optional. A tool that needs a sandbox, in an agent with no `workspace`, fails at definition time.
  - Each limit has a platform default and a platform maximum (6.9). A value over the maximum fails at definition time.
  - The table holds run, state, volume, base commit, branch, keep-until.
  Verify: `bun test platform/define platform/db`.
  Done (2026-11-30): `bun test platform/define platform/db` passes, 68 tests. `bun run check` passes, with 1069 tests and 180 browser tests.
  - The migration is `0020_workspaces.sql`, because `0019_skipped_slots.sql` has the number 19. `platform/define/index.ts` also changed, to export the new types.
  - A tool says that it needs a sandbox with `needsSandbox: true`. `ToolContext.sandbox` is bound to the run, and it holds `commandSec`, `exec`, `status`, `readFile` and `writeFile`.
  - Platform maxima: memory 8192 MB, 9 processors, 512 processes, 9 GiB of disk, 600 s for a command, 60 minutes for a run. M4 6.9 states only the one for a command. The reasons are in `platform/define/agent.ts`. No data supports the one for a run.
  - `limits.maxMinutes` is 60 by default on each agent, also with no workspace. Nothing enforces it before the executor task.
  - The output limit and the bundle size of 6.9 have no field in `workspace.limits`.
  - No committed test runs the queries of `platform/db/workspaces.ts`. A throwaway script ran each one against PostgreSQL.
  - Open: `result.url` is a field of the type only. `platform/runs/lifecycle.ts` and `platform/db/runs.ts` keep the sentence and the fold label, and no later task lists them for the URL.
  - Open: `platform/runtime/ledger.ts` builds the tool context, so it must set `sandbox`. No later task lists it.

- [x] **T07: `shell.run`**
  Spec: M4 6.3, 6.5. Decisions: D11, D14. Model: `claude-opus-5-5`. Depends: T04, T06. Minutes: 35.
  Files: `platform/tools/shell.ts`, `platform/tools/shell.test.ts`, `platform/tools/output.ts`, `platform/tools/output.test.ts`, `platform/tools/index.ts`.
  Acceptance:
  - A code other than 0 and a kill at the time limit are results, not failed calls. A failure of the sandbox fails the call.
  - The result is cut at 30 000 characters: the first 10 000 and the last 20 000, with a line that names the cut and the log file. Terminal control codes are removed.
  - `reconcile` answers each row of the table in 6.5, against the fake sandbox.
  Verify: `bun test platform/tools/shell.test.ts platform/tools/output.test.ts`.
  Done (2026-12-01): the verify command passes, 15 tests. `bun run check` passes, with 1102 tests and 180 browser tests.
  - The result is plain text: a first line says how the command ended, then the clean, cut output. An object would reach the model as JSON with escaped newlines.
  - The tool runs `cd /work/repo || exit` before the command, because the sandbox starts commands in `/work`. A missing clone fails the command, not the call.
  - A time limit above `commandSec` is cut to it. A command that still runs 30 s past its limit fails the call. No data supports the 30 s.
  - A `lost` command says that the host or its container stopped, with no time, because nothing records it.
  - For the executor task: `createToolCaller` still does not set `ctx.sandbox`.
  - For the recovery task: `reconcile` throws when the sandbox fails, so `interrupted.ts` gives "unknown" and the run waits for the owner. M4 6.5 says a shell command never makes a run wait. Its wait also starts at the recovery, because the status gives no start time.
  - For the live output task: the tool sends no live output yet, and a terminal block must read the code and the duration from the first line.

- [x] **T08: `fs.read`, `fs.search`, `fs.write`, `fs.edit`**
  Spec: M4 6.3, 6.5. Decision: D6. Model: `claude-sonnet-5-5`. Depends: T07. Minutes: 18.
  Files: `platform/tools/fs.ts`, `platform/tools/fs.test.ts`, `platform/tools/diff.ts`, `platform/tools/index.ts`.
  Acceptance:
  - `fs.edit` fails when the string is absent or not unique. `fs.write` and `fs.edit` return a diff.
  - The string work runs in the service. Bytes move only through `Sandbox.readFile` and `writeFile`.
  - The reconciles of 6.5: `fs.write` compares the file with the input. `fs.edit` looks for the new and the old string.
  Verify: `bun test platform/tools/fs.test.ts`.
  Done (2026-12-01): the verify command passes, 30 tests. Typecheck, lint, the format check, 1134 unit tests and 29 sandbox tests pass.
  - A new `ToolError` marks what the model can put right, such as a wrong path or a text that is not in the file. The model gets it as an error result, and the run goes on. A failure of the sandbox still fails the call.
  - A relative path starts at `/work/repo`. A write keeps the mode of the old file, follows a link only inside `/work`, and gives `bad_path` for a folder or a path below a file.
  - `fs.read` and `fs.edit` take no file over 10 MiB, and refuse a file that is not UTF-8 text. The error sends the model to `shell.run`. No data supports the 10 MiB.
  - `fs.search` runs ripgrep in the container with a 60 s limit. It skips `.git`, follows `.gitignore`, and skips `node_modules` in a name search.
  - A diff over 30 000 characters goes in full to `/work/logs/<call id>/diff`. The `diff` library computes it, with a 1 s limit.
  - The edit reconcile does not count the old text where it is part of the new text, else an edit that adds a line would run twice. An edit whose old and new text cannot be told apart fails at once. This refines M4 6.5, and the owner must confirm it.
  - Also fixed, in its own commit: a memory kill left an empty file `oom` in the service folder, because conmon writes it into the folder that Podman starts in.
  - For the executor task: nothing locks a file against two parallel writes, and the ledger migration comment is stale.
  - For the recovery task: an edit reconcile that throws makes the run wait for the owner, as for `shell.run`.

- [ ] **C10: the tool set on small coding tasks (S10)**
  Spec: M4 3.1, 14 S10. Model: `claude-sonnet-5-5`. Depends: T08, T04. Needs the owner: the go for the cost. Minutes: 10 + wait.
  Acceptance:
  - A script in `scripts/checks/m4/` runs a set of small tasks in a scratch repository, on the model of B2, with the tools of T07 and T08 in a real container.
  - The result gives, for each task: done or not, the number of commands, the cost.
  Verify: the report of the script. Result in M4 3.1. A poor result moves the tool names and input shapes toward the built-in ones first.

- [x] **T09: The workspace in the executor**
  Spec: M4 6.4, 6.6, 6.9. Decision: D15. Criteria: 35, 44. Model: `claude-opus-5-5`. Depends: T06, T07. Minutes: 35.
  Files: `platform/runs/workspace.ts`, `platform/runs/workspace.test.ts`, `platform/runs/executor.ts`, `platform/controls/cancel.ts`.
  Acceptance:
  - Make at the start (a failure is kind `start`), stop at a wait, start at a resume, remove at the end as the table of 6.6 says.
  - The run time limit counts `running` time only, and fails the run with a clear reason.
  - Cancel calls `Sandbox.kill(run)`, then interrupts the run. The run ends in 5 seconds or less and the command is dead (35).
  Verify: `bun test platform/runs/workspace.test.ts platform/controls`.
  Done (2026-12-01): the verify command passes, 64 tests. `bun run check` passes, with 1142 tests and 180 browser tests. `bun run test:sandbox` passes, 30 tests.
  - A new `Sandbox.removeContainer` deletes the container and keeps the volume, so a failed or cancelled run frees its memory at once (6.6). The contract test runs it on both sandboxes.
  - The executor binds the sandbox to the run and passes it through the runner to `createToolCaller`, which sets `ctx.sandbox`. The command limit is `workspace.limits.commandSec`.
  - The workspace row tells the first stream from a later one. With no row, the executor makes the volume. With a row, it starts the container, and makes it again when it is gone.
  - The proxy starts before the sandbox. A wait stops both. Each end removes the proxy, so its access log goes too.
  - The running time is the new column `runs.running_ms` (migration `0021_running_time.sql`), the sum of each stream from its start to its end. A wait adds nothing. A run past its limit fails with kind `platform` at its last step. A cancel wins over the time limit.
  - The kill of a cancel is in `executor.interrupt`, not in `platform/controls/cancel.ts`: the cancel already calls it, and the stop for a deploy does not. A command that starts between the kill and the interrupt dies when the container goes.
  - A missing image fails the run with kind `start` and the build command in the reason. A service with no sandbox fails such a run the same way.
  - For the recovery task: `interrupted.ts` gives the reruns with no reconcile against the sandbox. The running time of a stream that a crash cut off is lost. A resume whose volume is gone gets a new, empty volume with no word to the model.
  - For the sweeper task: the keep time is the constant 7 days in `platform/runs/workspace.ts`, until `SANDBOX_KEEP_DAYS` replaces it. The sweeper must also remove `agents-egress-*` containers and the live rows of ended runs.
  - For the retry task: a retry starts with a new time budget and a new proxy.
  - Open: nothing locks a file against two parallel writes. The ledger migration comment is still stale.

- [x] **T10: Recovery with a workspace**
  Spec: M4 6.5. Criteria: 37, 38, 39. Model: `claude-opus-5-5`. Depends: T08, T09. Minutes: 35.
  Files: `platform/runs/interrupted.ts`, `platform/runs/recovery.ts`, `platform/runs/recovery-workspace.test.ts`.
  Acceptance:
  - An integration test for each row of the table in 6.5: the command ended, still runs, was killed, never started. No command runs two times. The run never waits for the owner for a shell command.
  - The first message of a recovered stream has the workspace line.
  - The reconcile note says "The tool checked. Its result: ...".
  Verify: `bun test platform/runs`.
  Done (2026-12-01): the verify command passes, 100 tests. `bun run check` passes, with 1151 tests and 180 browser tests. No Podman code changed, so `bun run test:sandbox` did not run.
  - The executor settles the interrupted calls of a resume after the sandbox starts, not in the claim. Claims run one at a time, and a reconcile can wait for a command up to its limit. The wait counts as running time.
  - The reconciles and the reruns get the sandbox of the run in the tool context.
  - A reconcile that cannot read its record in the sandbox throws the new `ReconcileError`. The call fails with source `reconcile`, and the run fails with no owner wait, as the handler would. Every other throw still means "not known" and asks the owner, such as an `fs.edit` whose file has neither text.
  - A stop for a deploy aborts the wait of a reconcile through `ctx.signal`. The call stays `started`, the command runs on, and the next start checks it again (39).
  - A stream that a crash cut off: the new column `runs.running_since` (migration `0022_running_since.sql`) marks its start. The recovery adds the time from it to the last event of the run. The time that the service was down does not count.
  - A resume whose volume is gone gets a line that says the workspace is new, in place of the workspace line. The check reads `Sandbox.list()`, only when the container is gone.
  - Open: a killed command has no duration. The table of 6.5 says "killed after about N s", and no record gives N. The model gets the text with no time.
  - Open: a recovered run that fails at its time limit, or at the open of its workspace, keeps its open calls `started`. Before this task the claim settled them first.
  - Open, not checked: a live call of `shell.run` gets no abort signal at a stop for a deploy, so the stop may wait for its command.
  - For the sweeper task, the retry task and the lock per file: this task changed nothing.

- [x] **T11: The memory total, the queue and the sweeper**
  Spec: M4 6.6, 6.9. Criteria: 45, 46. Model: `claude-sonnet-5-5`. Depends: T09. Minutes: 18.
  Files: `platform/sandbox/sweeper.ts`, `platform/sandbox/sweeper.test.ts`, `platform/runs/lifecycle.ts`, `platform/config.ts`.
  Acceptance:
  - `SANDBOX_MEMORY_TOTAL_MB` (default 8192), `SANDBOX_KEEP_DAYS` (default 7) and `SANDBOX_MIN_FREE_DISK_GB` in the config.
  - A run that does not fit under the memory total, or below the free disk, stays `queued` with that reason (46).
  - The sweeper runs at start and each hour. It removes volumes past the keep time and orphans with the prefix (45). The service measures each live volume each minute and fails a run over its disk limit.
  Verify: `bun test platform/sandbox/sweeper.test.ts platform/runs`.
  Done (2026-12-01): the verify command passes, 116 tests. `bun run check` passes, with 1168 tests and 180 browser tests. `bun run test:sandbox` passes, 32 tests.
  - `platform/runs/admission.ts` holds the memory total and the free disk. A run with a workspace takes its memory from its claim to the end of its stream, so a waiting run holds none. `lifecycle.ts` did not change, because a hold is not a state move.
  - The runs that wait for memory go on in their order. No later run with a workspace passes the first of them, so small runs do not starve a big one. A run that needs more than the total blocks no run, and its reason says so.
  - The free disk check applies to new runs only, as a resume and a recovery have their volume. When the read of the free disk fails, the run starts, so its real error shows.
  - `SANDBOX_MIN_FREE_DISK_GB` has the default 4, because the default disk limit of a workspace is 4 GiB. The spec gives no default, and no other data backs this one. The three defaults are in `platform/sandbox/defaults.ts`.
  - The hold reason is in memory, as the hold is, so there is no migration. The runs API gives it as the reason of a queued run.
  - The executor measures the volume of each running run at the start of its stream and then each minute. It does not measure a waiting run, whose container is stopped. A volume above its limit kills the commands, fails the run with kind `platform` and keeps the volume.
  - The new `Sandbox.volumeBytes` uses `podman unshare du`. The account reads all files of the volume there, so the agent cannot hide a part of it.
  - The sweeper (`platform/sandbox/sweeper.ts`) runs at the start, after the queue lock and the recovery, and then each hour. It ends the live rows of ended runs, removes kept volumes past their time, and removes orphan containers, volumes, proxies and egress folders. `SANDBOX_KEEP_DAYS` replaces `defaultKeepDays`.
  - A service with no workspace agent and no workspace row makes no Podman call in a sweep.
  - The sweeper removes each unknown `agents-run-` and `agents-egress-` resource of the account. So only one service with one database can use Podman in one account. `docs/host.md` says this, with the three settings.
  - A cancel failed with "did not settle" when it came while a slot checked a recovery that then waited. `interrupt` now returns false for a held run, and a test covers it.
  - For the retry task: create the run row before `copyVolume`, and insert its workspace row at the copy. The sweeper removes a volume with no run row, and the volume of an ended run with no workspace row. A retry from the failed step of a run that passed its disk limit hits the limit again.
  - Open: a held resume or recovery shows no reason in the feed. Only a queued run does.
  - Open, not checked: a first hold sends no state notice, so the web app may show the default queued reason until its next refresh.
  - Open: the container of a held recovery may still run, and the memory total does not count it.
  - Open: a volume can pass its limit for up to one minute.
  - Open: `.env.example` has no lines for the three settings. The owner adds them.

- [x] **T12: Retry from the failed step with a copied volume**
  Spec: M4 6.5 (Retry). Model: `claude-opus-5-5`. Depends: T09, T02. Minutes: 23.
  Files: `platform/controls/retry.ts`, `platform/controls/retry.test.ts`, `platform/sandbox/podman.ts`, `platform/sandbox/podman.sandbox.ts`.
  Acceptance:
  - Retry from the failed step copies the volume. The failed run and its workspace do not change.
  - When the volume is gone, only the retry from the start is offered. That retry makes a new clone.
  Verify: `bun test platform/controls/retry.test.ts` and `bun run test:sandbox`.
  Done (2026-12-01): `bun test platform/controls/retry.test.ts` passes, 17 tests. `bun run test:sandbox` passes, 34 tests. In `bun run check`, the typecheck, the lint, the format check and 180 browser tests pass. `bun run test` has 1172 passes and 1 fail, see the last open item. The task took 18 minutes.
  - The executor makes the copy, at the first open of the workspace of the retry, not the retrier. The run row is there and `running`, and `workspaces.open` inserts the workspace row before `copyVolume`. So the sweeper never sees the copy as an orphan, and a copy does not race the claim. A test names the sweep during the copy.
  - The workspace row of the retry takes the base commit of the failed run. The retry has its own container, egress proxy and branch, by its own run id. A test checks the proxy and the branch.
  - `copyVolume` takes the image of the new run, in the interface, in Podman and in the fake. The label of the copy names that image, as the image of the failed run can be gone. A Podman test untags the old image before the copy.
  - Podman now checks that the source volume exists, because a mount of a missing volume makes an empty one. A contract test covers it.
  - When the workspace row is `removed` or the volume is not in Podman, a step retry is a conflict (409) that names the retry from the start. That retry makes a new volume and a new clone.
  - Disk limit: the retrier measures the volume of the failed run against the disk limit of the agent now. When the volume is over it, a step retry is a conflict that says to retry from the start or raise `workspace.limits.diskGb`. Reason: spec 6.9 fails a run above its limit, and the disk watch measures at the start of the stream, so the copy would fail at once. A check by failure kind was the other choice. It lost, because a disk failure has kind `platform` and the check would block the retry after the owner raises the limit.
  - No migration.
  - Open: the web still shows "Retry from step" for a run whose volume is gone or over its limit. The API answers 409 with the reason, and the pinned bar shows it. A real offer needs a workspace field in `ApiRun`, which T21 can add.
  - Open: a crash between the workspace row and the copy, or a copy cut off in the middle, lets the recovery start on an empty or partial volume. The model gets no word of it.
  - Open: the volume of the failed run can pass its keep time while the retry waits in the queue. The retry then fails with kind `start` and a message that says to retry from the start.
  - Open: a step retry gives the model no line about the state of its workspace.
  - Open, not from this task: the test "a live plan-pool run at the ceiling stops at its next step and asks" in `platform/budget/enforce.test.ts` fails on the base commit too. The 7-day window in 18 fixtures under `tests/fixtures/sdk/` has `resetsAt` 1796133600, which passed on 2026-12-01 at 14:00 UTC. So the sample is old and the run does not reach the ceiling.

### Checkpoint: workspace
- [x] `bun run check` and `bun run test:sandbox` pass. `/code-review` on the module diff, findings fixed. Minutes: 22.
  Result (2026-12-01): main merged in with no conflict. The review found 10 problems. 8 are fixed, 1 needs no change, and 1 stays as the owner accepted it. 1179 unit tests, 180 browser tests and 34 sandbox tests pass.
  - A cancel no longer answers 409 after it worked. A retry copy that a crash cut off is made again, or the retry fails.
  - The sweeper removes only the sandboxes and proxies with the instance label of its own service (`SANDBOX_INSTANCE`, default a hash of the database host, port and name). Unlabelled ones from before stay, and need a removal by hand on the host.
  - The time limit also stops a recovery that waits for an interrupted command. The kill and the interrupt of a passed limit end before the stream of the run ends.
  - A run that needs more memory than `SANDBOX_MEMORY_TOTAL_MB` fails at its start. The config refuses values under the minimums. A Podman error at the retry check gives a 503.
  - New migration `0023_workspace_copy`. Kept as the owner accepted it: the 60-minute run limit for all agents (spec 6.9).

## repo

- [x] **T13: The mirror, the bundle in, the clone with no origin**
  Spec: M4 6.7 (Clone). Decision: D12. Model: `claude-sonnet-5-5`. Depends: T09, C9. Minutes: 9.
  Files: `platform/repo/mirror.ts`, `platform/repo/mirror.test.ts`, `platform/runs/workspace.ts`.
  Acceptance:
  - The service fetches the default branch into its bare mirror, with the token only in the env of the git process.
  - A bundle of the base commit goes into the container. The clone there has an origin that does not exist, so `git push` and `git fetch` fail.
  - The tests use a local bare repository as "GitHub".
  Verify: `bun test platform/repo`.
  Done (2026-12-01): the verify command passes, 8 tests. The sandbox tests pass, 33 tests. One of them is new and clones in a real container. The typecheck, the lint and the format check pass, with 1185 tests and 180 browser tests. The browser tests ran with 2 workers.
  - The mirror works in two steps. It first puts the base commit into the mirror, then it clones. The run stores the base commit between the two steps. One clone method lost: a clone that is cut off would then leave no base commit.
  - Each agent has one bare mirror, and each run has its own ref in it. The ref keeps the base commit, also after the default branch moves.
  - A sandbox with no repository gets a clone: at the first stream, on a new volume, or after a clone that was cut off. The clone is made next to `/work/repo` and renamed as its last step. It never replaces a repository that is there. A marker file lost (the agent can delete it). A database flag lost (it needs a migration). A clone only on a new volume lost (a cut-off clone would leave an empty workspace).
  - When a later start makes a new clone, the model learns that its workspace is new, also when the container was there.
  - A cancel and a stop for a deploy end the fetch and the clone. A cancel ends the run as cancelled. A stop for a deploy leaves it `running`.
  - The token goes into the env of the fetch only, as a header for the one repository URL. Git follows no redirect with it. The mirror maintenance runs with no token. Error texts hide it.
  - A service with no mirrors fails the start of a run that has a workspace.
  - `platform/runs/executor.ts`, `platform/main.ts`, `platform/db/workspaces.ts` and `docs/host.md` changed too, outside the file list.
  - `close` of the database pool returned before its connections closed, so a test run logged pool errors at times. It now waits for them, in its own commit.
  Open gaps:
  - Nothing reads a token yet (the token task), so a private repository fails at its start. No test called GitHub or used a real token. The owner's token check stays open.
  - A clone with a base commit fails when the mirror is gone and the default branch no longer holds that commit.
  - Nothing removes the refs of the runs, so a mirror grows with each run.
  - The service holds the whole bundle in memory.
  - Submodules and LFS files are not fetched. The clone sets no commit identity.
  - The time limit and the disk limit of a run start to count down after the workspace opens. Until then only the limits of the fetch and the clone (10 minutes each) apply.
  - If the agent deletes `.git/HEAD` while a command runs and the service restarts, the next start kills that command.
  - For the retry task: a copied volume has the repository, so no clone runs. The row of the new run gets the base commit of the old run. This is closed in the merge of the two tasks, and a retry test checks it.

- [x] **T14: Async approval views with context**
  Spec: M4 6.4. Model: `claude-sonnet-5-5`. Depends: T06. Minutes: 9.
  Files: `platform/define/tool.ts`, `platform/runs/approvals.ts`, `platform/runs/approvals.test.ts`.
  Acceptance:
  - `approval(input, context)` may be async and may read the sandbox. A view that throws fails the call, not the service.
  Verify: `bun test platform/runs/approvals.test.ts`.
  Done (2026-12-01): the verify command passes, 3 tests. The typecheck, the lint and the format check pass, with 1171 tests and 180 browser tests. The browser tests ran with 2 workers.
  - The view runs when the platform decides on the call. So a view that throws denies that one call with the reason, opens no card, and the run goes on. A build of the views at the end of the stream lost: a failed call then needs an answer before the owner sees it, and a resume of its own.
  - The view is not built again after the answer.
  - A call gets the plain view only when its tool has no view or its input is not valid. A new approval with no built view throws.
  - At a recovery, a view that throws fails the interrupted call. The message says that it is not known if the call took effect. A tool with `returnErrors: false` then fails the run. A plain rerun card lost: it shows the words of the model, and an approval runs a write that the owner did not see. A stop during the view stops the recovery.
  - `platform/runs/executor.ts` and `platform/runs/interrupted.ts` changed too, outside the file list, to give the view its sandbox. No Podman code changed.
  - The live run test of the plan ceiling in `platform/budget/enforce.test.ts` failed on the base commit too, because its recorded plan window reset at 14:00 UTC on 2026-12-01. It now sets its own clock, in its own commit.
  - Open: with 4 workers and a machine load up to 67, two full browser runs failed on `e2e/steer.spec.ts`. The test passes alone, on this branch and on the base commit.
  - Open, not checked: the SDK gives a hook a time limit, and the service sets none. No test ran a slow view with the real SDK.
  - Open: another call of the same turn can change the workspace after the view.
  - For the pull request task: a view that runs a command in the sandbox needs a call id other than the tool call id.

- [ ] **T15: `pr.open`**
  Spec: M4 6.7, 6.5. Facts: F22 to F26 (read them again first). Criteria: 34, 41, 43. Model: `claude-opus-5-5`. Depends: T13, T14, C9. Minutes: 35.
  Files: `platform/repo/handoff.ts`, `platform/repo/github.ts`, `platform/tools/pr.ts`, `platform/tools/pr.test.ts`, `platform/repo/handoff.test.ts`.
  Acceptance:
  - The steps of 6.7: the bundle out with a size limit, the fetch with `transfer.fsckObjects` into a ref of the service, the ancestor test, the file list from the mirror, the push to `agent/<agent id>/<run number>`, the pull request with the run line.
  - The card shows the files that the service computed. A test denies a call whose model text and real diff differ, and checks what the card showed (S17, 34).
  - C7 as a test: a hostile workspace config and hooks run no program outside the sandbox (43). `reconcile` follows 6.5. A second call opens no second pull request (41).
  Verify: `bun test platform/repo platform/tools/pr.test.ts`.

- [ ] **T16: The token in the config and the start check**
  Spec: M4 6.7, 9. Decision: D4 option 1. Criterion: 40. Model: `claude-sonnet-5-5`. Depends: T15, C9. Minutes: 9.
  Files: `platform/config.ts`, `platform/config.test.ts`, `platform/main.ts`, `docs/host.md`.
  Acceptance:
  - `GITHUB_TOKEN_<AGENT_ID>` for each agent with a workspace. The service does not start when one is absent, and names the variable, never the value.
  - The token is in no child env, no file of the sandbox and no event of the run (40).
  - `docs/host.md` gives the token permissions, the ruleset and the check of the workflows of a repository (S12).
  Verify: `bun test platform/config.test.ts platform/main.test.ts`.

### Checkpoint: repo
- [ ] `bun run check` and `bun run test:sandbox` pass. `/code-review` on the module diff, findings fixed. Minutes: 22.

## web

- [x] **T19: Mocks of E1, E3, E4 and E5**
  Done on 2026-11-30. The picks are in M4 section 8.

- [x] **T17: The `output` format, `ToolContext.emit`, the live output event**
  Spec: M4 6.4, 8 (E1, E2), 9. Decision: D18. Model: `claude-opus-5-5`. Depends: T07. Minutes: 23.
  Files: `platform/define/tool.ts`, `platform/runtime/wrap-tools.ts`, `platform/runs/live-buffer.ts`, `platform/http/api-types.ts`, `platform/http/sse.test.ts`.
  Acceptance:
  - A tool definition has an optional `output: "text" | "terminal" | "diff"`. The API carries it with each tool step.
  - `emit(chunk)` sends output to SSE clients while the call runs, and not into the event log. `shell.run` emits the output as it comes.
  Verify: `bun test platform/http/sse.test.ts platform/runtime`.
  Done (2026-12-01): the verify command passes, 227 tests. `bun test platform/tools` passes, 131 tests. `bun run check` passes, with 1176 tests and 180 browser tests. No Podman code changed, so `test:sandbox` did not run.
  - The output rides on the runner stream as a `tool.output` delta with `stored: false` and no `seq`, so it keeps its order with `step.start`, and the executor never stores it. Path: `ToolContext.emit`, the ledger, `wrapTools`, the mapper, the stream. The fake runner sends the same event.
  - The SSE frame is `{type: "tool.output", step, toolUseId, text, snapshot?: true}` with no id. A client that connects mid-call gets the open output of each step as one frame with `snapshot: true`.
  - The live buffer keeps the last 30 000 characters of each open tool step and clears them at its `step.end`. The cap matches `outputLimits.maxChars`. No data backs it.
  - The format comes from the current tool definition when the API answers, not from a stored field. So there is no migration and old logs get it. A changed definition changes the format of old runs. `ApiTool.output` is the format or `"text"`. `ApiStep.output` is null for a text or thinking step. A tool `step.start` frame has `output`.
  - `shell.run` (`terminal`) emits whole lines only, because `cleanText` cannot clean a split escape code. A progress line with no line end shows only when it ends. `fs.write` and `fs.edit` are `diff`.
  - The status of a long command gives a head, a cut line and a tail, so the follower finds the last 4 KB it sent in the new tail. When it cannot, it emits a line that says it skipped a part. No data backs the 4 KB key.
  - Open gaps: a reconcile after a restart emits nothing. A chunk before the mapper opens the step is dropped. The web client does not show `tool.output` yet (T20). No executor test proves that `tool.output` stays out of the log. It holds by `isStored`. The cut path did not run against real Podman.

- [ ] **T18: Recordings of SDK streams with the new tools**
  Spec: M4 10. Model: `claude-sonnet-5-5`. Depends: T15, T17. Minutes: 9.
  Files: `tests/fixtures/sdk/workspace-*.jsonl`, `tests/fixtures/sdk/README.md`.
  Acceptance:
  - Recordings that call `shell.run`, each `fs` tool and `pr.open`, for the fake runner. Each is scrubbed: no local path, no email, no real id (V1 U4).
  Verify: `bun test platform/runtime`.
  - [x] The recordings of `shell.run` and the `fs` tools. Done (2026-12-01): the verify command passes, 206 tests. `bun test scripts` passes, 33 tests. Typecheck, lint and the format check pass. 2 real queries.
    - `workspace-shell` calls `shell.run` two times, with exit code 0 and exit code 1. `workspace-files` calls `fs.search`, `fs.read`, `fs.edit` and `fs.write`. `tests/fixtures/sdk/README.md` lists every recording.
    - The record script runs the real handlers through `wrapTools` on a fake sandbox. `tests/fixtures/workspace-repo.ts` holds the agent, the files and the scripted command results, for the script and the replay test.
    - The scrubber now replaces the Linux user runtime folder. The first files kept the user id in the messaging socket path, and `findLeaks` did not see it.
  - [ ] The `pr.open` recording is still open. It waits for the `pr.open` task (T15).
  - Open gaps: an agent plays the two new recordings only with exactly these five tools and no `result`, because of the `system:init` check. Both use the same tool use ids, so one run cannot play both. The command results and the search result are scripted, not from real commands.

- [x] **T20: E1 and E2: the terminal block, the diff block, live output**
  Spec: M4 8, E1 and E2 picks. Criterion: 36. Model: `claude-fable-5-2`. Depends: T17, T18. Minutes: 23.
  Files: `web/src/components/run/steps.tsx`, `web/src/components/run/terminal-block.tsx`, `web/src/components/run/diff-block.tsx`, `web/src/api/steps.ts`, `web/src/api/steps.test.ts`.
  Acceptance:
  - The UI picks the block from the `output` field, never from a tool name.
  - The look follows the picks of section 8: the header, the pill, the footer, the cut line, the wrap toggle, the line numbers of the new file, the time bar while running.
  Verify: `bun test web/src/api` and a screenshot of each block in both themes.
  Done (2026-12-01): `bun test web/src/api` passes, 162 tests. `bun test platform/http platform/define platform/tools platform/runtime` passes, 451 tests. Typecheck, lint and the format check pass. `bun run test:e2e` passes, 180 browser tests, in one run. The coordinator has the four screenshots.
  - The stream reducer keeps three new facts of a tool step: `format` (the `output` field of its `step.start` frame), `liveOutput` (the `tool.output` chunks) and `limitSec`. A `snapshot` frame replaces the live output. The result of the call clears it. A chunk after the result is dropped. The page keeps the last 30 000 characters of live output, as the service does.
  - `web/src/api/steps.ts` holds the two view models. The terminal view reads the end of a command from the first sentence that `shell.run` writes, and the cut from the line of `cutOutput`. A text in another form shows whole, with no pill. The diff view reads a unified diff of one file. A result that is not a diff, as "nothing changed", shows in the generic block.
  - One addition to the platform, in its own commit: a tool definition can have `limitSec(input, limits)`, and the `tool.input` frame carries its value as `limitSec`. Section 9 of the spec does not list it. The reason: the time bar needs the real limit, which is the smaller of the value of the model, the default of the tool and `workspace.limits.commandSec`. The browser knows only the first. Without the field, the bar does not show and the rest works. The owner kept the field (2026-12-01).
  - The terminal block is open while its command runs and closes to one line at the end, as a thinking step does. The owner can open or close it at any time. Live output stays at its newest line until the reader scrolls up.
  - The arrow of the header shows when the command has more than one line or is wider than the header. A `ResizeObserver` measures the width.
  - A command of a run that ended before it gets the pill "stopped", not "you cancelled" as in the mock. The step does not say who ended the run.
  - The cut footer reads "The agent got the first 10,000 and the last 20,000 characters", with the log path. The result does not hold the full size, so the block cannot show "of 91 480" as the mock did.
  - The wrap toggle is on the diff block too. The pick names long lines of E1, and the mock had the toggle only on the terminal block.
  - A diff with two changed parts shows a dashed line between them, and the numbers go on at the next part. A line after a cut of the service has no number, and a cut diff shows no counts.
  - The mock coloured lines with "fail", "error" and a check mark. The build does not: the service removes the colour codes, and a guess from words would colour lines wrongly.
  - A tool with the format `text` or `diff` that sends live output shows it in a plain block while it runs.
  - The icon of a step with a block comes from its format. Other tool steps keep the icon that `toolIcon` picks from the tool name. That code is from V1.
  - Open gaps: the screenshots come from a throwaway page that plays invented frames through the real reducer and the real step rows, not from a run. The browser flow task (T22) proves the blocks in a run. The clock of a live step that started again at a reload is fixed: the server now sends the age of each replayed event (web review fixes, 2026-12-01). The view model matches the sentences of `shell.run` by text, and only the cut line has a test against the real function. No browser test covers the blocks. The header arrow, the wrap toggle and the follow of live output have no test.

- [x] **T21: E3, E4, E5: the Workspace card, the result link, the Sandboxes card**
  Spec: M4 8, E3 to E5 picks, 9. Model: `claude-fable-5-2`. Depends: T03, T11, T20. Minutes: 23.
  Files: `platform/http/routes/agents.ts`, `platform/http/routes/machine.ts`, `web/src/components/agent/workspace-card.tsx`, `web/src/components/machine/sandboxes-card.tsx`, `web/src/components/run/run-view.tsx`.
  Acceptance:
  - `GET /api/agents/:id` returns `workspace` with the installed tools from the image label. `GET /api/machine` returns the sandbox numbers.
  - The cards and the "Open PR #N" button and "PR #N" chip follow the picks of section 8.
  Verify: `bun test platform/http` and a screenshot of each card, wide and narrow, in both themes.
  Done (2026-12-01): typecheck, lint and the format check pass. `bun run test` passes, 1225 tests. The browser tests pass, 180 tests with 2 workers. `bun run test:sandbox` passes, 36 tests, on its second run. The coordinator has the screenshots.
  - API. `ApiAgent.workspace` holds the repository, the branch as `agent/<id>/<run>`, the egress hosts, the limits, the keep days and the installed tools. `limits.maxMinutes` is new beside `maxTurns`. The name of the image stays on the server. `MachineResponse.sandboxes` holds the live sandboxes with their memory, the number that fits, and the disk of the container storage. It is null when no agent has a workspace, and then the service makes no Podman call for it.
  - Two new methods of `Sandbox`: `imageTools` reads the label `agents.tools`, and `storage` reads `podman system df` and the disk of the volume folder. The routes keep each answer for 60 seconds, because `system df` walks every volume. A real Podman test covers both.
  - "The number that fits" counts a next sandbox with the largest memory of the agents, so it is never more than what can start.
  - The result link. No migration: `ApiRun.resultUrl` comes from the `url` of the last stored `result` event of the run, with one query for a page of runs, and only for agents whose result schema has `url`. The model writes the link, so only a plain https URL with no user name passes. A test names the `javascript:` case.
  - A link to a GitHub pull request shows as "Open PR #N" and "PR #N". Any other link shows as "Open link" and "Link". The run view had no end card for a passed run. A run with a link now has one, in place of the end marker. A run with no link keeps the marker.
  - The feed entry of a run with a link is a box with two links: the link to the run covers the box, and the chip sits above it. Other entries did not change.
  - `ApiRun.workspace` holds the state of the workspace row, its keep time and `copy`: `ok`, `gone` or `over_limit`. The feed and the run view offer "Retry from step" only for `ok`, and say why for the other two. The size of a kept volume is measured one time in 5 minutes. When Podman does not answer, the retry shows and the API has the last word, as before.
  - The "One PR per run" part of the Workspace card shows for an agent with a tool named `pr.open`, with its rule. The service decides this, not the UI. No agent has that tool before the `pr.open` task.
  - The Workspace card sits between the budget card and the tools card. In a narrow card each value sits under its label, which the mock did not show.
  - Open: the Sandboxes card has a meter in each half, not the 24 hour bars of the pick. The machine samples hold no sandbox numbers, and a new column needs a migration. In a narrow card the halves sit one under the other.
  - Open: a `result_url` column would be simpler than the read from the event log. It needs a migration, so the owner decides.
  - Open: the answer of a control (cancel, retry, start) has `resultUrl` and `workspace` null. The web reads both from the lists and the detail.
  - Open: no browser test and no accessibility scan covers the two cards, as no fixture agent has a workspace.

- [x] **T22: One browser flow**
  Spec: M4 10, `docs/testing.md` (a critical flow). Model: `claude-sonnet-5-5`. Depends: T20, T21. Minutes: 9.
  Files: `e2e/workspace.spec.ts`.
  Acceptance:
  - Against the fake runner: a live command shows its output while it runs, an edit shows a diff, the owner approves `pr.open`, and the end card shows the link.
  - The bug it catches: "a long command looks dead, or the owner approves a pull request without the real file list".
  Verify: `bun run test:e2e -- workspace`.
  Done (2026-12-01), but the `pr.open` approval is not covered: typecheck, lint and the format check pass. `bun run test` passes, 1225 tests. The new spec passes 5 times in a row. The browser tests pass, 181 tests with 2 workers.
  - One test: `bun test` shows two lines, one at a time, while it runs. `fs.edit` shows its diff block. The end card links "Open PR #7".
  - Break check: with the live output stopped after its first part, the spec fails at the second line. With the raw output in place of the diff block, it fails at the diff.
  - No one recording holds the whole flow. The fake service joins one from `workspace-shell`, `workspace-files` and `structured-output`. The fake runner did not change.
  - The fixture agent is `tests/fixtures/agents/workspace-agent.ts`, the file that M4 10 names. A fake service with no sandbox leaves it out, so the other browser tests did not change.
  - Fixed on the way: the "Open PR #N" link had the role of a button. An empty thought had a gap before its arrow.
  - Open: the approval of `pr.open` with its changed files. The tool and its recording wait on a GitHub token. Then add the tool to the fixture agent, join the recorded approval and its resume into the flow, give the fake service a GitHub side, and approve the step in the spec before the link.
  - Open: no browser test and no accessibility scan covers the Workspace and Sandboxes cards. The shared fake service has no sandbox.
  - Open: the diff block and the terminal block add `scroll-fade-y` to a block that has `scroll-fade-x`. Both utilities set one mask, so the diff block shows a hard side edge on a phone. Not fixed.

### Checkpoint: web
- [ ] `bun run check` passes. `/code-review` on the module diff, findings fixed. The owner looks at the screenshots. Minutes: 22.

## coding-agent

- [ ] **T23: The fixture agent and a whole run**
  Spec: M4 10. Criteria: 33, 47. Model: `claude-sonnet-5-5`. Depends: T18, T16. Minutes: 9.
  Files: `tests/fixtures/agents/workspace-agent.ts`, `tests/workspace.test.ts`.
  Acceptance:
  - A whole run with Postgres, the fake runner and the fake sandbox: clone, edit, command, `pr.open` with its approval, against a local bare repository.
  - Each workspace tool call has a start and a result record. The `tools` of `system:init` equal the definition (33).
  - The fixture changes no file in `platform/` or `web/` (47).
  Verify: `bun test tests/workspace.test.ts`.

- [ ] **T24: `agents/coding-agent.ts`**
  Spec: M4 6.10, 7. Assumptions: B1 to B8. Model: `claude-sonnet-5-5`. Depends: T23. Minutes: 9.
  Files: `agents/coding-agent.ts`, `agents/coding-prompt.ts`, `agents/coding-agent.test.ts`.
  Acceptance:
  - The shape of section 7, on this repository (B4), with egress `registry.npmjs.org` only and no `web.fetch` (D16).
  - The result sentence "Opened pull request #N: title", fold label "pull request opened". A run with no change says so and opens none.
  Verify: `bun test agents/coding-agent.test.ts`.

- [ ] **T25: The live tests**
  Spec: M4 10, 14 S2. Criteria: 37, 41, 48. Model: `claude-opus-5-5`. Depends: T24. Needs the owner: a scratch repository and its token. Minutes: 35.
  Files: `tests/live/coding.live.ts`, `tests/live/coding-kill.live.ts`, `tests/live/agents/coding-scratch.ts`.
  Acceptance:
  - A small model takes a task in the scratch repository to a commit, the approval and a real pull request.
  - A hard kill of the service during a command, then a start: the run goes on, no command runs two times.
  - A result of 30 000 characters: the model sees its last line (S2).
  Verify: `bun run test:live coding`.

- [ ] **T26: Docs and the `SPEC.md` edits**
  Spec: M4 9, 10, 11. Model: `claude-sonnet-5-5`. Depends: T25. Minutes: 9.
  Files: `docs/release.md`, `docs/criteria.md`, `SPEC.md`.
  Acceptance:
  - `docs/release.md` runs `test:sandbox` before a release, on the development machine and on the host.
  - `docs/criteria.md` maps criteria 29 to 49 to a test or a named manual check.
  - The `SPEC.md` edits of M4 section 9, with the `limitSec` field of a tool definition and of the `tool.input` frame.
  Verify: `bun run check`.

### Checkpoint: M4 complete
- [ ] `bun run check` and `bun run test:sandbox` pass with no warning (49). `/code-review` on the module diff, findings fixed. Minutes: 22.
- [ ] On the host, after the owner deploys from `main`: a restart of `agents.service` during a long command leaves the container and the command alive (S7, 39). If it kills them, `docs/host.md` gets the extra step of M4 6.5.
- [ ] On the host, after the owner deploys from `main`: 3 of 3 runs of a small task to a pull request whose checks pass (48).
