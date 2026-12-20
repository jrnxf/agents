# The runner as a launch agent

Wave 5. Spec: [the runner](../spec.md), sections 5.5 and 6 (item 2), and question 7.1. Decision [0010](../../../decisions/0010-a-thin-electron-shell.md): the shell starts the runner and watches it.

## Facts

The man pages are the `launchctl(1)` and `launchd.plist(5)` pages of macOS 26.6, read on 2026-12-20.

| Fact | Where |
|---|---|
| `launchctl bootstrap <domain> <plist>` loads a service into a domain. `launchctl bootout <service-target>` removes it. `load` and `unload` are legacy: "Recommended alternative subcommands: bootstrap \| bootout \| enable \| disable" | `launchctl(1)`, "SUBCOMMANDS" and "LEGACY SUBCOMMANDS" |
| `gui/<uid>` is the domain of the user who logged in at the GUI. A service in it is `gui/<uid>/<label>` | `launchctl(1)`, the domain targets |
| A disabled service "cannot be loaded in the specified domain until it is once again enabled. This state persists across boots" | `launchctl(1)`, `enable \| disable` |
| `launchctl kickstart <service-target>` runs a service now. With `-k`, it kills the running instance first | `launchctl(1)`, `kickstart` |
| `kickstart -k` sends `SIGTERM`, waits for the job to exit, and starts the new one after the throttle time. The call took 8s to 9s, so it blocks its caller that long | Measured on 2026-12-20 on macOS 26.6 with a probe agent in `gui/<uid>` (PR 446 review, and again for this file) |
| `bootout` returns at once, before the job exits. Until the job exits, `launchctl print gui/<uid>/<label>` exits with status 0 and `bootstrap` fails with status 5 ("Input/output error"). When the job is gone, `print` exits with status 113. A probe job that took 4s to stop was gone after 5s | Measured on 2026-12-20 on macOS 26.6 with a probe agent |
| `bootstrap` fails with status 5 for three causes: a disabled service, an old job that still stops, and a service that is already loaded. `kickstart` and `print` of a disabled service that is not loaded exit with status 113 | Measured on 2026-12-20 on macOS 26.6 with a probe agent (PR 446 re-check, and again for this file) |
| `bootout` of a service that is not loaded fails with status 3 ("No such process") | Measured on 2026-12-20 on macOS 26.6 with a probe agent |
| `disable` of a service that runs exits with status 0 and leaves the job running. A `bootout` after it stops the job, and a `bootstrap` after that fails with status 5 | Measured on 2026-12-20 on macOS 26.6 with a probe agent |
| `kickstart` of a job that `bootout` still stops exits with status 0 and starts nothing: the job is gone after the stop, and `print` then exits with status 113 | Measured on 2026-12-20 on macOS 26.6 with a probe agent |
| The output of `launchctl print` "is NOT API in any sense at all. Do NOT rely on the structure or information" | `launchctl(1)`, `print` |
| Per-user agents of the user go in `~/Library/LaunchAgents` | `launchd.plist(5)`, "FILES" |
| `KeepAlive` with `SuccessfulExit` false restarts the job when it exits with a status other than 0. It implies `RunAtLoad`. A job that exits fast and often is throttled. `ThrottleInterval` defaults to one spawn each 10 seconds | `launchd.plist(5)`, `KeepAlive`, `ThrottleInterval` |
| `ExitTimeOut` is the time between `SIGTERM` and `SIGKILL` when the job stops. Its default is "system-defined" | `launchd.plist(5)`, `ExitTimeOut` |
| "When a job dies, launchd kills any remaining processes with the same process group ID as the job" (unless `AbandonProcessGroup` is true). This does not reach the agent: the Claude driver starts Claude Code in a process group of its own, so the restart rule still ends it | `launchd.plist(5)`, `AbandonProcessGroup`. `runner/drivers/claude/process.ts` |
| With no `ProcessType`, "the system will apply light resource limits to the job, throttling its CPU usage and I/O bandwidth". `Interactive` jobs "run with the same resource limitations as apps, that is to say, none" | `launchd.plist(5)`, `ProcessType` |
| A `~` in `StandardErrorPath` is not expanded: the job does not start, and `print` shows the last exit code 78 (`EX_CONFIG`). `bootstrap` of that plist still exits with status 0, so status 0 does not mean that the runner runs. The same plist with the absolute path starts and writes the file. `launchd` creates a missing log folder, with mode `0744` | Measured on 2026-12-20 on macOS 26.6 with a probe agent |
| `StandardOutPath` and `StandardErrorPath` send the output of the job to a file. `AssociatedBundleIdentifiers` names the app of a plist in the Login Items of System Settings: "If an app installs a legacy plist the plist should include this key" | `launchd.plist(5)` |
| `Program` must be an absolute path. `BundleProgram`, a path inside the app, "is only supported for plists that are installed using SMAppService" | `launchd.plist(5)`, `Program`, `BundleProgram` |
| `SMAppService` controls "helper executables that live inside an app's main bundle". A launch agent of `SMAppService` names a plist in the app's `Contents/Library/LaunchAgents` | [Apple, `SMAppService`](https://developer.apple.com/documentation/servicemanagement/smappservice), [`agent(plistName:)`](https://developer.apple.com/documentation/servicemanagement/smappservice/agent(plistname:)), read on 2026-12-20 |
| Electron registers such an agent with `app.setLoginItemSettings({ type: "agentService" })`. Its status can be `requires-approval`. It works reliably only in an app that is signed and notarized | Electron docs, `docs/api/app.md`, read through context7 on 2026-12-20 |
| `bun build --compile` makes one executable. Bun signs an arm64 macOS executable ad hoc | Bun docs, `docs/compiler/executables.mdx`, and `src/exe_format/macho.rs`, read through context7 on 2026-12-20 |
| A job of `launchd` gets `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, the standard utilities path (`_PATH_STDPATH`). Its environment also has `SHELL`, `HOME`, `USER`, `TMPDIR` and `SSH_AUTH_SOCK` | Measured on 2026-12-20 on macOS 26.6 with a probe agent (PR 446 review, and again for this file). `paths.h` of the macOS SDK, line 67 |
| `zsh -l -c` reads `.zshenv`, `.zprofile` and `.zlogin`, but not `.zshrc`. Many version managers (mise, nvm) add themselves to `PATH` in `.zshrc`. `-i` reads `.zshrc`, but it can print text or wait for input | `zsh(1)`, "STARTUP/SHUTDOWN FILES" |
| The Claude driver has no `env` option. The process that it starts gets the `env` that the Agent SDK passes, which is `process.env` by default. The driver takes `pathToClaudeCodeExecutable` | `runner/drivers/claude/driver.ts` |
| `stop` of the runner core calls `close` of each thread host and does not wait for it. Then it closes the store. `close` of a host calls `stop` of its driver, which waits for the agent to exit. It does not wait for the lane: a job that started before the close (a `message.send` that awaits `driver.start`, then stages and commits) can still commit after it. After a close, each sink call returns at once | `runner/core/core.ts`, `runner/thread/host.ts` (`serial`, `halt`, the sink) |
| A stop of the Claude driver waits for the agent to exit, up to about 20s | Spec section 5.4 |

## What

1. **The stop.** `runner/main.ts` (issue 08) takes `SIGTERM`. It closes the server, stops the core, and exits with status 0.
   - The stop writes nothing. A turn that runs stays cut, so the restart rule resumes it at the next start (spec section 5.5: a clean stop counts as a restart recovery).
   - Change `stop` of the core to return a promise. It closes the hosts in parallel (`Promise.all`), so several threads of about 20s each stay inside `ExitTimeOut`. Only then does it close the store.
   - `close` of a host waits for `halt` and then for the lane to drain: `close: async () => { await halt({ group: false }); await last }`. So no job in flight writes to a closed store. The wait goes in `close`, not in `halt`, because `thread.delete` and a failed `recover` call `halt` from inside a lane job (`runner/thread/host.ts`). There `last` is the job that awaits `halt`, so a wait in `halt` waits for itself and never returns. `fail()` shares `halt` too. Only the core's stop calls `close`, from outside the lane.
   - A second `SIGTERM` during the stop does nothing more. `launchd` sends `SIGKILL` after `ExitTimeOut`.
2. **The binary.** A script builds `runner/main.ts` with `bun build --compile` for `bun-darwin-arm64` and `bun-darwin-x64`. Measure that the compiled binary starts Claude Code through the Agent SDK, which looks for its own CLI. If it does not, record the path that the SDK looked for, and let `main.ts` pass `pathToClaudeCodeExecutable` to the driver. The driver takes it already, so the driver does not change.
3. **The plist**, as a pure function in `runner/launchd/`. Its keys:
   - `Label`: one constant (see the picks). The function takes the label, the path of the binary and an optional map for `EnvironmentVariables`. The shell passes no map. The test on a Mac passes a test label, a test data folder and the fake driver, so it never touches the owner's runner.
   - `ProgramArguments`: the absolute path of the installed binary (see the picks).
   - `RunAtLoad` true, and `KeepAlive` with `SuccessfulExit` false. So `launchd` starts the runner at login and after a crash, but not after a clean stop.
   - `ExitTimeOut` 30. The stop waits for each driver, up to about 20s (spec section 5.4), and 30 leaves room. Measure the stop time of a runner with a live turn, and set the number from it.
   - `ProcessType`: measure one test run of this repository under no `ProcessType` and under `Interactive`, and pick from the numbers. A turn runs the owner's builds and tests, so a throttle slows the owner's work.
   - `StandardErrorPath`: the absolute path of `Library/Logs/agents/runner.stderr.log` in the home folder. The function builds it from the home folder, because `launchd` does not expand `~`, and a `~` stops the job from starting (section "Facts"). It holds only what a crash prints before the log of item 6 opens, so it stays small and nothing rotates it.
   - `AssociatedBundleIdentifiers`: the bundle id of the desktop app, so the Login Items of System Settings show the app's name.
4. **The install, the start and the stop**, as functions in `runner/launchd/` that the shell calls. They run in the main process of Electron, not in Bun, so they use only `node:` modules. They take the command runner and the file system as arguments, so a test gives fakes.
   - `install(bundled)`: copy the binary out of the app to its place (see the picks). Write it to a temporary file in the same folder, then rename it. Write the plist to `~/Library/LaunchAgents/<label>.plist` the same way. Create `~/Library/Logs/agents` with mode `0700`. Then `launchctl bootout`, wait until the old job is gone, and `launchctl bootstrap gui/<uid> <plist>`. Status 3 from `bootout` means that the service was not loaded, and is not an error. Any other status that is not 0 is an error. A status 5 from `bootstrap` goes through the same check as in `ensure()`: a disabled agent keeps its files, and `install` reports `down`. `install` never runs `launchctl enable`.
   - The wait after `bootout`: poll the exit status of `launchctl print gui/<uid>/<label>` every 250 ms until it is 113 (not loaded), for at most `ExitTimeOut` plus 10s. Then fail with an error that names the label. `bootout` returns before the job exits, and a `bootstrap` before the exit fails with status 5 (section "Facts"). The poll reads only the exit status, not the output, so the rule of `ensure()` still holds. A retry of `bootstrap` on status 5 needs no second command, but status 5 has three causes (section "Facts"), so the retry cannot tell them apart. The poll can.
   - `start()`: the owner starts the runner from the app. It runs `launchctl enable gui/<uid>/<label>`, then `ensure()`. A disabled service "persists across boots", so it is the owner's off switch, and only the owner's own act turns it back on.
   - `ensure()` starts the runner when it does not run. The shell calls it at each start. It asks `GET /v1/info` on the socket (issue 08). An answer is `up`. With no answer, it runs `install` when the plist or the binary is missing. Else it reads the exit status of `launchctl print gui/<uid>/<label>` first:
     - Status 0: the service is loaded. `ensure()` runs `launchctl kickstart gui/<uid>/<label>`.
     - Status 113: the service is not loaded. `ensure()` runs `bootstrap`.
     - A status 5 from `bootstrap` has three causes (section "Facts"), so `ensure()` does not map it to `down`. It reads the status of `print` again. 113 means a disabled agent or another load error: `ensure()` leaves it down and reports `down`. 0 means that another caller loaded it, or that an old job still stops: `ensure()` runs the poll of `install` until `GET /v1/info` answers or `print` gives 113, and then runs `bootstrap` once more.
     - After a `kickstart` or a `bootstrap` with status 0, `ensure()` reports `starting` and asks `GET /v1/info` until it answers, for at most the throttle time plus 10s. Then it reports `up` or `down`. Status 0 does not prove a start: `bootstrap` exits 0 for a job that cannot start, and `kickstart` exits 0 for a job that still stops (section "Facts").
     - It reads only exit statuses, never the output of `launchctl print`.
   - `stop()`: the owner stops the runner from the app. It runs `launchctl disable gui/<uid>/<label>`, then `bootout`, then the poll of `install`. It is the pair of `start()`. `disable` first leaves the job running (section "Facts"), and no caller can load the service again between the two commands. The plist stays. The runner stays down until the owner starts it from the app, at the next login too.
   - `uninstall()`: `bootout`, then remove the plist and the binary. The store stays.
   - `watch(onChange)`: hold `GET /v1/threads/events` open on the socket. A stream that ends means the runner is down. Then call `ensure()` and report `up`, `starting` or `down` to the shell. A watch that holds a stream sees a crash at once, with no poll.
   - The shell keeps one state for its own acts: `stopping`, `updating` or none. `stop()` and the update of item 5 set it, and clear it when they end. While it is set, a stream that ends does not call `ensure()`. Else `ensure()` starts the runner again during a stop, or runs its own `bootstrap` during the poll of an update, and one of the two `bootstrap` calls fails with status 5. After the state clears, `watch()` opens the stream again.
5. **The update of the runner.** The app carries the runner binary. The installed copy lives outside the app, so an update of the app does not cut a turn (spec section 6, item 2).
   - At each start of the shell, compare the SHA-256 of the binary in the app with the installed one. A hash needs no change of `GET /v1/info`.
   - When they differ, wait until no turn runs (the summaries of `GET /v1/threads`, issue 08), or until the owner asks for the update.
   - Then set the state `updating` of item 4. Write the new binary to a temporary file and rename it over the old one. The rename keeps the file of the running runner. Then run `launchctl kickstart -k gui/<uid>/<label>`. The restart rule decides for a turn that started in between.
   - When the plist changed too, run `bootout`, wait until the old job is gone (the poll of item 4), and run `bootstrap`, in place of `kickstart -k`. A path of the binary that changes is such a change of the plist, so it needs no manual step on a Mac.
6. **The log.** The runner writes its own log to `~/Library/Logs/agents/runner.log`. At start, and when the file is over 10 MB, it renames the file to `runner.log.1` and opens a new one. No data exists for the size. The runner writes its own file, so it can rename it. A file that `launchd` opened for `StandardOutPath` stays open in the job.
7. **The `PATH` of a thread.** The runner gets the standard utilities path from `launchd` (section "Facts"), so the agent cannot find the owner's tools (`git` from Homebrew, `bun`, a version manager). So at start the runner reads the `PATH` of the owner's shell and sets `process.env.PATH` once. Each driver then passes it on through the `env` of the Agent SDK, with no change of the driver.
   - `$SHELL -l -c 'printenv PATH'` misses a tool that `.zshrc` adds. Measure `$SHELL -l -i -c 'printenv PATH'` on the owner's shell, and pick from what each one finds. `-i` can print text or wait for input, so the read has a time limit of 5s, takes the last line of the output, and keeps the `launchd` `PATH` when it fails.

## Why

The owner picked a runner of its own, started at login (spec question 7.1). A thread then goes on when the app quits, and the phone reaches a Mac thread through the hub while the app is closed. `launchd` starts the runner at login and after a crash, and the shell only installs it and watches it (decision 0010).

## Acceptance check

- On a Mac, `install` loads the agent, and `GET /v1/info` on the socket answers. A `kill -9` of the runner brings a new one within the throttle time, and the new one answers.
- With a live turn of the fake driver, `launchctl kickstart -k` stops the runner, and the next start resumes the turn (spec section 5.5). The test installs the built binary under a test label, with `AGENTS_RUNNER_DATA` set to a temporary folder and `AGENTS_RUNNER_FAKE_SCRIPT` set to a script whose `start` turn writes a `run.start` event and a `saved` step, and then holds (issue 08, item 5). With no `run.start` or no saved data, the restart rule gives `wait` with `runner_restart_no_session`, not `resume` (spec section 5.5). The `resume` turn of the script ends with its `result`, and the test reads that `result` on the stream. It boots out the test label at the end.
- An update while no turn runs replaces the binary, and the new runner answers.
- The tests of the plist and of the functions of item 4 run on Linux with fakes. The test with real `launchctl` skips off macOS, because CI runs on Linux. Do not add a macOS runner to CI.
- `bun preflight` passes.

## Tests

1. "a clean stop writes a result, so the cut turn never resumes"
2. "a command in flight during a clean stop commits to a closed store"
3. "the shell starts an agent that the owner disabled"
4. "an install over a running agent fails to bootstrap" (the fake command runner answers `print` with 0 for a while, then 113. `bootstrap` must come only after the 113)
5. "an update writes over the running binary in place"
6. "an update cuts a turn that could have finished first"
7. "the watch misses a runner that crashed"
8. "a stop of the runner starts it again" (the fake command runner ends the stream during `stop()`. The watch must run no `kickstart` and no `bootstrap`, and a later `ensure()` must leave the disabled agent down)

## Dependencies

Issue 08: the socket, `GET /v1/info`, `GET /v1/threads` and `GET /v1/threads/events`, and `runner/main.ts` with its switch for the fake driver. The two list paths wait for issue 08's open question 2 (the schema of a thread summary), so `watch()` and the wait of the update wait for it too. If that question stays open, `watch()` can hold the stream of one thread, `GET /v1/threads/:thread/events`, which needs no summary. It needs the `idleTimeout: 0` of issue 08, item 2. This fallback has two gaps. A fresh runner has no thread, so it has no stream to hold. A delete of the thread ends its stream with no frame (issue 08, item 3), so it reads as "the runner is down". The fallback holds the stream of the newest thread, moves to another one after a delete, and polls `GET /v1/info` when no thread exists.

## What it does not do

- The screens of the shell: the state of the runner, the button for an update, and the setting of the log. The desktop shell spec owns them.
- The signing and the notarization of the app and of the binary. The desktop shell spec owns them. Whether macOS asks the owner to allow the launch agent (Background Task Management) was not read in a source. The build checks it on a Mac and records what it saw.
- A runner on Linux or Windows (spec section 10).
- The line to the hub. It starts with the runner, but its spec is the spec of the hub copy.

## Picks

These are cheap to undo, so the builder builds them as written.

1. **The label.** One constant in `runner/launchd/`, `com.github.jrnxf.agents.runner`. Decision 0014, decision 7 already says to use "agents" until the final name. The installer keeps a list of old labels, and `install` boots out each one that it finds, so a later rename is one more entry in that list. The log folder and the data folder of spec section 5.2 change with the same name.
2. **Where the binary lives.** `bin/agents-runner` in the data folder of the runner (spec section 5.2). The owner can write there with no password, so an update needs no prompt. The other way is `~/Library/Application Support/agents/bin/`, out of the folder of the store. A later move is cheap: the shell writes the new plist and runs `bootout` and `bootstrap` when the plist changes (item 5), so no Mac needs a manual step.

## Open questions

Each one is costly to undo, so the builder asks the owner before building it.

1. **How the launch agent is installed.** Pick: a plist in `~/Library/LaunchAgents` with `launchctl bootstrap`, as item 4 says. The plist names a binary outside the app, as spec section 6, item 2 says. The other way is `SMAppService`, through Electron's `setLoginItemSettings`. It is the newer API of Apple, and it shows the agent under the app in the Login Items. But `BundleProgram` needs a path inside the app, so if the plist names its binary that way, an update of the app replaces the binary of the running runner. No source read here says whether such a plist can name an absolute `Program` outside the app. It also works reliably only in an app that is signed and notarized. A later change of the way moves the plist and the binary on each Mac.
