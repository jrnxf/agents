# The runner at login

Wave 6. Spec: [the desktop shell](../spec.md), sections 5.5 and 5.6. Runner: [section 6, item 2](../../runner/spec.md).

## What

1. The package of issue 14 carries the runner binary and its launchd plist in `Contents/Library/LaunchAgents`.
2. On the first start, the shell copies the runner binary to the folder of the runner, outside the bundle. The runner spec keeps the binary outside the bundle, so an update of the app does not cut a turn.
3. Prove that an `SMAppService` plist can name the program outside the bundle. If it cannot, name the other way in the pull request and stop. One other way is a plist in `~/Library/LaunchAgents`, loaded with `launchctl bootstrap`.
4. Prove that a runner made with `bun build --compile` runs under the agent. If it does not, name the other way in the pull request and stop.
5. At first start, the shell calls `app.setLoginItemSettings({ openAtLogin: true, type: 'agentService', serviceName })`.
6. The shell keeps the last `serviceName` that it registered in its own file. Before it registers, it removes the login item of an old `serviceName`, if the constant changed: `app.setLoginItemSettings({ openAtLogin: false, type: 'agentService', serviceName: old })`. So a rename of the placeholder leaves no stale entry in Login Items (spec section 5.19).
7. It reads the status with `app.getLoginItemSettings({ type: 'agentService', serviceName })`, with the same `serviceName`. Without these options, the call reads the app, not the runner. The status `requires-approval` becomes the 503 reason `requires-approval` of the bridge (issue 03).
8. `startRunner()` of the preload calls `launchctl kickstart` on the agent.
9. `openLoginItems()` of the preload opens `x-apple.systempreferences:com.apple.LoginItems-Settings.extension`.
10. When a new app carries a newer runner than the installed one, the shell copies it in and restarts the agent. The restart rule of the runner then runs (runner spec section 5.5).

## Why

The owner decided that the runner starts at login (runner spec section 6, item 2). The app installs it, so the owner runs no command. The login item needs a built bundle, and Electron says that an app that is not signed may fail to register with no sign (spec section 2). So this issue comes after the package of issue 14.

## Acceptance check

- On a signed build, `getLoginItemSettings({ type: 'agentService', serviceName })` reports `enabled` or `requires-approval` after the first start. On an unsigned build, record what it reports. Record which build ran in the pull request.
- After the first start, the runner binary is in the folder of the runner, and no path of the agent points inside the bundle.
- With the agent stopped, "Start the runner" starts it, and the window shows the threads within 10s.
- With the status `requires-approval`, the banner shows, and "Open Login Items" opens Login Items in System Settings. Record the macOS version in the pull request.
- A package with another `serviceName` removes the login item of the old one: `getLoginItemSettings` with the old name gives `not-registered`.
- A package with a newer runner binary replaces the installed one and restarts the agent once. A package with the same runner restarts nothing.
- `bun preflight` passes.

## Tests

1. "the login item reads the status of the app, not of the runner"
2. "an update of the app with the same runner restarts the runner"

## Dependencies

Issues 03 and 14. On a real Mac it also needs the runner issue of the launchd agent (runner spec section 8, "These parts wait").
