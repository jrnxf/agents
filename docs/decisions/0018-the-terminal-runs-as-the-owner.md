# 0018: The terminal runs as the owner

Status: the owner picked each option on 2026-12-23, in two rounds. Round 1 picked ghostty-web to draw the terminal. Round 2 replaced it with xterm.js.

## Question

A thread of this Mac gets a terminal drawer (thread screens 5.16). Four choices last:

1. Where does the PTY run: in the runner, or in the Electron app?
2. As whom does the shell run: as the owner, or in the sandbox of the thread?
3. What happens to the shell when the drawer hides?
4. What draws the terminal in the window?

## The data

What comparable products do, read on 2026-12-23:

| Product | PTY | As whom | When hidden |
|---|---|---|---|
| T3 Code | node-pty, in the server process on the host, not in the window | The owner: `$SHELL` | The shell keeps running. The server keeps 5,000 lines or 8 MiB of output "across reconnects" |
| VS Code | node-pty, in a separate pty host process. It draws with @xterm/xterm | The owner: the system shell | A reload reconnects to the process |
| Cursor | As VS Code | The owner. Only the agent's commands run in a sandbox | As VS Code |
| Zed | alacritty_terminal, in the process | The owner: the shell of the user record | It saves its terminal tabs for the next start |
| Claude Code desktop | Not stated | Not stated | Not stated. It opens in the session's folder |

No product found runs the owner's terminal in the agent's sandbox.

Measured on this repository with Bun 1.4.5 (`Bun.spawn` with `terminal`): `stty size` gave `40 120` after a resize to 120 by 40, and `proc.exited` gave the shell's exit code. After the exit, the PTY was still open, so the runner closes it itself. A key of the runner did not reach the shell when `env` was an explicit object.

@xterm/xterm 6.0.0 is 88 KB gzip (`lib/xterm.mjs`), with no dependencies. The CSP of the shell already allows the inline styles that it needs (`desktop/main/scheme.ts`).

## Decision

1. **The PTY runs in the runner**, with the PTY of Bun. No native module. The window never sends a path: the runner finds the folder from the thread id.
2. **The shell runs as the owner**, outside the sandbox, with an env from an allow-list (runner spec 5.17). No other key of the runner reaches it.
3. **The shell keeps running while hidden.** The runner keeps the last 1,048,576 code units of its output. A tab's X, the archive or the delete of the thread, and the stop of the runner end it.
4. **xterm.js draws it**: @xterm/xterm 6.0.0 and @xterm/addon-fit 0.11.0, loaded with the drawer.

## The options

| Option | Why it lost, or won |
|---|---|
| The PTY in the runner | Picked. The shape of T3 Code. No native module, and the bridge of the app already carries SSE and request bodies to the socket |
| node-pty in the Electron app | A native addon of 64 MB to rebuild for each Electron version and to sign. Decision 0010 keeps the shell thin |
| A shell in the sandbox of the thread | No product found does it. The owner's own tools, keychain and GitHub sign-in would not work |
| End the shell when the drawer hides | T3 Code and VS Code keep it. A long build would die on a hide |
| ghostty-web 0.4.0 | The pick of round 1. Round 2 replaced it with xterm.js, the library of VS Code |

## The reach

The socket can run any command as the owner already (runner spec 5.7). The new reach is a login shell in a folder that an agent can write. A login shell reads only the owner's rc files, not a file in the folder, unless the owner set up a tool such as direnv. Only the socket serves the terminal paths: no hub frame names a terminal, and the tool server on TCP serves only `/mcp/*`.

## What can reverse it

A need for a terminal on a phone or through the hub. That needs its own check of the owner first, because the socket's file mode would no longer guard it.
