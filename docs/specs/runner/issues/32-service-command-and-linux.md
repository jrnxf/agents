# The service command and a runner on Linux

Status: built in the pull request that adds this file. Spec section 5.18.

A machine that the Mac app adds over SSH has no Mac app to install the runner. The runner binary must install itself as a user service there, on macOS and on Linux, with no sudo. Before this issue, the runner ran only on macOS: the data and log folders were Mac paths, each binary held the Claude Code of macOS, and on Linux the keep-awake started a shell once a second for as long as the runner ran, because Linux has no `pmset`.

## What it does

1. `agents-runner service install|remove|status [--json]` (`runner/service/cli.ts`, a branch in `runner/main.ts`). On macOS it drives the launch agent of issue 07. On Linux it drives a systemd user unit (`runner/systemd/unit.ts`). `--json` prints one JSON line for the Mac app. Only a compiled runner installs itself. The unit pins the data and log folders with two `Environment=` lines, and it refuses a path with `$`, `"`, `\`, `'`, a control character, U+2028 or U+2029 with a clear error.
2. The Linux folders follow the XDG base directory spec (`runner/launchd/paths.ts`): `~/.local/share/agents/runner` and `~/.local/state/agents/logs` by default. The Mac paths do not change.
3. `scripts/build-runner.ts` builds `linux-x64` and `linux-arm64`, each with the glibc Claude Code package of `bun.lock`. The Mac targets keep their names.
4. The keep-awake starts no process off macOS (`runner/awake/keep-awake.ts`).
5. A thread may not write the `systemd`, `environment.d` and `autostart` folders of the config home, the `systemd` and `dbus-1` folders of the data home, the `systemd` folder of `$XDG_RUNTIME_DIR`, `~/.bashrc.d` and the X session files (`runner/drivers/claude/later-run.ts`), the Linux twin of the launch agents folder of issue 26.

## Not in this issue

- The release assets of the Linux binaries and their checksums: the next pull request of the remote runner.
- The SSH add in the Mac app, the probe, the host key step and the tunnel: later pull requests.
- A musl system such as Alpine, and Windows.
- Linger: the command reports it and does not turn it on.

## Acceptance

- [x] A test that fails on the old code: a Linux keep-awake starts no process in 3s (`runner/awake/keep-awake.test.ts`). On the old code it started 3.
- [x] The unit quotes a path with a space and a `%`, holds only the two folder lines, and refuses a path with `$`, `"`, `\`, `'`, a control character, U+2028 or U+2029 before the unit is written. Status and a second install use the folders of the unit. A second install leaves one unit and restarts the runner (`runner/systemd/unit.test.ts`).
- [x] The rules deny a systemd unit or drop-in in the config home, the data home or the runtime dir, an `environment.d` file, an autostart entry, a D-Bus service, a `~/.bashrc.d` file or an X session file (`runner/drivers/claude/later-run.test.ts`).
- [x] The `runner-linux` job of CI builds the `linux-x64` binary, runs `service status --json`, starts the runner until it serves its socket, and runs the extracted Claude Code with `--version`.
