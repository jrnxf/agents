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
| The output of `launchctl print` "is NOT API in any sense at all. Do NOT rely on the structure or information" | `launchctl(1)`, `print` |
| Per-user agents of the user go in `~/Library/LaunchAgents` | `launchd.plist(5)`, "FILES" |
| `KeepAlive` with `SuccessfulExit` false restarts the job when it exits with a status other than 0. It implies `RunAtLoad`. A job that exits fast and often is throttled. `ThrottleInterval` defaults to one spawn each 10 seconds | `launchd.plist(5)`, `KeepAlive`, `ThrottleInterval` |
| `ExitTimeOut` is the time between `SIGTERM` and `SIGKILL` when the job stops. Its default is "system-defined" | `launchd.plist(5)`, `ExitTimeOut` |
| "When a job dies, launchd kills any remaining processes with the same process group ID as the job" (unless `AbandonProcessGroup` is true) | `launchd.plist(5)`, `AbandonProcessGroup` |
| With no `ProcessType`, "the system will apply light resource limits to the job, throttling its CPU usage and I/O bandwidth". `Interactive` jobs "run with the same resource limitations as apps, that is to say, none" | `launchd.plist(5)`, `ProcessType` |
| `StandardOutPath` and `StandardErrorPath` send the output of the job to a file. `AssociatedBundleIdentifiers` names the app of a plist in the Login Items of System Settings: "If an app installs a legacy plist the plist should include this key" | `launchd.plist(5)` |
| `Program` must be an absolute path. `BundleProgram`, a path inside the app, "is only supported for plists that are installed using SMAppService" | `launchd.plist(5)`, `Program`, `BundleProgram` |
| `SMAppService` controls "helper executables that live inside an app's main bundle". A launch agent of `SMAppService` names a plist in the app's `Contents/Library/LaunchAgents` | [Apple, `SMAppService`](https://developer.apple.com/documentation/servicemanagement/smappservice), [`agent(plistName:)`](https://developer.apple.com/documentation/servicemanagement/smappservice/agent(plistname:)), read on 2026-12-20 |
| Electron registers such an agent with `app.setLoginItemSettings({ type: "agentService" })`. Its status can be `requires-approval`. It works reliably only in an app that is signed and notarized | Electron docs, `docs/api/app.md`, read through context7 on 2026-12-20 |
| `bun build --compile` makes one executable. Bun signs an arm64 macOS executable ad hoc | Bun docs, `docs/compiler/executables.mdx`, and `src/exe_format/macho.rs`, read through context7 on 2026-12-20 |
| The default path of the system is `/usr/bin:/bin:/usr/sbin:/sbin` (`_PATH_STDPATH`). The man page gives no other `PATH` for a job | `paths.h` of the macOS SDK, line 67. `launchd.plist(5)`, `ProgramArguments` |
| `stop` of the runner core calls `close` of each thread host and does not wait for it. Then it closes the store. `close` of a host calls `stop` of its driver, which waits for the agent to exit | `runner/core/core.ts`, `runner/thread/host.ts` (`halt`) |
| A stop of the Claude driver waits for the agent to exit, up to about 20s | Spec section 5.4 |

## What

1. **The stop.** `runner/main.ts` (issue 08) takes `SIGTERM`. It closes the server, stops the core, and exits with status 0.
   - The stop writes nothing. A turn that runs stays cut, so the restart rule resumes it at the next start (spec section 5.5: a clean stop counts as a restart recovery).
   - `stop` of the core returns a promise. It waits for `close` of each thread host before it closes the store. So no driver writes to a closed store.
   - A second `SIGTERM` during the stop does nothing more. `launchd` sends `SIGKILL` after `ExitTimeOut`.
2. **The binary.** A script builds `runner/main.ts` with `bun build --compile` for `bun-darwin-arm64` and `bun-darwin-x64`. Measure that the compiled binary starts Claude Code through the Agent SDK, which looks for its own CLI. If it does not, record the gap in the pull request and do not change the driver here.
3. **The plist**, as a pure function in `runner/launchd/`. Its keys:
   - `Label`: one constant. See open question 2.
   - `ProgramArguments`: the absolute path of the installed binary. See open question 3.
   - `RunAtLoad` true, and `KeepAlive` with `SuccessfulExit` false. So `launchd` starts the runner at login and after a crash, but not after a clean stop.
   - `ExitTimeOut` 30. The stop waits for each driver, up to about 20s (spec section 5.4), and 30 leaves room. Measure the stop time of a runner with a live turn, and set the number from it.
   - `ProcessType`: measure one test run of this repository under no `ProcessType` and under `Interactive`, and pick from the numbers. A turn runs the owner's builds and tests, so a throttle slows the owner's work.
   - `StandardErrorPath`: `~/Library/Logs/agents/runner.stderr.log`. It holds what a crash prints before the log of item 6 opens.
   - `AssociatedBundleIdentifiers`: the bundle id of the desktop app, so the Login Items of System Settings show the app's name.
4. **The install, the start and the stop**, as functions in `runner/launchd/` that the shell calls. They run in the main process of Electron, not in Bun, so they use only `node:` modules. They take the command runner and the file system as arguments, so a test gives fakes.
   - `install(bundled)`: copy the binary out of the app to its place (open question 3). Write it to a temporary file in the same folder, then rename it. Write the plist to `~/Library/LaunchAgents/<label>.plist` the same way. Then `launchctl enable`, `launchctl bootout` (a service that is not loaded is not an error here), and `launchctl bootstrap gui/<uid> <plist>`.
   - `ensure()` starts the runner when it does not run. It asks `GET /v1/info` on the socket (issue 08). With no answer, it runs `install` when the plist or the binary is missing. Else it runs `launchctl kickstart gui/<uid>/<label>`. If the service is not loaded, it runs `bootstrap`. It never reads the output of `launchctl print`.
   - `stop()`: `launchctl bootout`. The plist stays, so the runner starts again at the next login.
   - `uninstall()`: `bootout`, then remove the plist and the binary. The store stays.
   - `watch(onChange)`: hold `GET /v1/threads/events` open on the socket. A stream that ends means the runner is down. Then call `ensure()` and report `up`, `starting` or `down` to the shell. A watch that holds a stream sees a crash at once, with no poll.
5. **The update of the runner.** The app carries the runner binary. The installed copy lives outside the app, so an update of the app does not cut a turn (spec section 6, item 2).
   - At each start of the shell, compare the SHA-256 of the binary in the app with the installed one. A hash needs no change of `GET /v1/info`.
   - When they differ, wait until no turn runs (the summaries of `GET /v1/threads`, issue 08), or until the owner asks for the update.
   - Then write the new binary to a temporary file and rename it over the old one. The rename keeps the file of the running runner. Then run `launchctl kickstart -k gui/<uid>/<label>`. The restart rule decides for a turn that started in between.
   - When the plist changed too, run `bootout` and `bootstrap` in place of `kickstart -k`.
6. **The log.** The runner writes its own log to `~/Library/Logs/agents/runner.log`. At start, and when the file is over 10 MB, it renames the file to `runner.log.1` and opens a new one. No data exists for the size. The runner writes its own file, so it can rename it. A file that `launchd` opened for `StandardOutPath` stays open in the job.
7. **The `PATH` of a thread.** Measure the `PATH` that the runner gets from `launchd`. If it is the default of the system, the agent cannot find the owner's tools (`git` from Homebrew, `bun`, a version manager). Then the runner reads the `PATH` of the owner's login shell at start (`$SHELL -l -c 'printenv PATH'`) and gives it to each driver.

## Why

The owner picked a runner of its own, started at login (spec question 7.1). A thread then goes on when the app quits, and the phone reaches a Mac thread through the hub while the app is closed. `launchd` starts the runner at login and after a crash, and the shell only installs it and watches it (decision 0010).

## Acceptance check

- On a Mac, `install` loads the agent, and `GET /v1/info` on the socket answers. A `kill -9` of the runner brings a new one within the throttle time, and the new one answers.
- With a live turn of the fake driver, `launchctl kickstart -k` stops the runner, and the next start resumes the turn (spec section 5.5).
- An update while no turn runs replaces the binary, and the new runner answers.
- The tests of the plist and of the functions of item 4 run on Linux with fakes. The test with real `launchctl` skips off macOS, because CI runs on Linux. Do not add a macOS runner to CI.
- `bun preflight` passes.

## Tests

1. "a clean stop writes a result, so the cut turn never resumes"
2. "a clean stop closes the store while a driver still writes"
3. "an install after the owner disabled the agent leaves it down"
4. "an install over a loaded agent fails to bootstrap"
5. "an update writes over the running binary in place"
6. "an update cuts a turn that could have finished first"
7. "the watch misses a runner that crashed"

## Dependencies

Issue 08: the socket, `GET /v1/info`, `GET /v1/threads` and `GET /v1/threads/events`, and `runner/main.ts`.

## What it does not do

- The screens of the shell: the state of the runner, the button for an update, and the setting of the log. The desktop shell spec owns them.
- The signing and the notarization of the app and of the binary. The desktop shell spec owns them. Whether macOS asks the owner to allow the launch agent (Background Task Management) was not read in a source. The build checks it on a Mac and records what it saw.
- A runner on Linux or Windows (spec section 10).
- The line to the hub. It starts with the runner, but its spec is the spec of the hub copy.

## Open questions

Each one is costly to undo, so the builder asks the owner before building it.

1. **How the launch agent is installed.** Pick: a plist in `~/Library/LaunchAgents` with `launchctl bootstrap`, as item 4 says. The plist names a binary outside the app, as spec section 6, item 2 says. The other way is `SMAppService`, through Electron's `setLoginItemSettings`. It is the newer API of Apple, and it shows the agent under the app in the Login Items. But it runs a helper that lives inside the app, so an update of the app would replace the binary of the running runner. It also works reliably only in an app that is signed and notarized. A later change of the way moves the plist and the binary on each Mac.
2. **The label.** Pick: one constant in `runner/launchd/`, `com.github.jrnxf.agents.runner`, until the final name (decision 0014, decision 7). The installer keeps a list of old labels, and `install` boots out each one that it finds. The log folder and the data folder of spec section 5.2 change with the same name.
3. **Where the binary lives.** Pick: `bin/agents-runner` in the data folder of the runner (spec section 5.2). The owner can write there with no password, so an update needs no prompt. The other way is `~/Library/Application Support/agents/bin/`, out of the folder of the store. Each plist names the path, so a change of the path is a change of the plist on each Mac.
