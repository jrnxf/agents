# SDK recordings

Each `.jsonl` file is a message stream of the Claude Agent SDK, one message per line. The fake runner (`platform/runtime/fake-runner.ts`) plays them, so tests need no model. A recording of several streams has the parts `.start`, `.resume` and `.resume-2`.

| Recording           | What it calls                                                       |
| ------------------- | ------------------------------------------------------------------- |
| `text`              | No tool. A text turn with deltas.                                   |
| `thinking`          | No tool. A thinking block.                                          |
| `tool-call`         | `demo.read_note`                                                    |
| `defer-allow`       | `demo.save_note`, deferred, then allowed                            |
| `defer-deny`        | `demo.save_note`, deferred, then denied                             |
| `ask-two`           | `demo.save_note`, `demo.send_mail`, each deferred                   |
| `ask-three`         | `demo.save_note`, `demo.send_mail`, `demo.add_event`, each deferred |
| `error-max-turns`   | `demo.read_note`, then the turn limit                               |
| `mirror-error`      | No tool. A session store that drops each append.                    |
| `structured-output` | The result of a run as structured output                            |
| `echo-read`         | `demo.read_note` one time. The script has no scenario.              |
| `notes-plan`        | `demo.read_note` 7 times. The script has no scenario.               |
| `workspace-shell`   | `shell.run` with `ls -1 src` (code 0) and `bun test` (code 1)       |
| `workspace-files`   | `fs.search`, `fs.read`, `fs.edit`, `fs.write`                       |

No recording calls `pr.open` yet.

## The workspace recordings

`tests/fixtures/workspace-repo.ts` holds their agent and their fake repository. The script records them with the real tool handlers, and a test runs each recorded call again on the same files.

The fake runner compares the tool list of a recording with the tools of the agent. So an agent plays these two only with exactly `shell.run`, the four `fs` tools and no `result`.

## Record again

Each name is one scenario of `scripts/record-sdk.ts`. The script runs real queries under the stored Claude login of the machine. With no name it records every scenario.

```sh
bun run scripts/record-sdk.ts workspace-shell workspace-files
```

The script scrubs each stream and refuses to write a file with a leak. Read the new files before you commit them. A new recording also holds a new 7-day reset time, which some tests compare with their own clock.

## The sandbox recording

`sandbox-builtins` is the stream of a run whose `claude` ran in its Podman sandbox with its built-in tools (M4 8). It calls Glob, Grep, Read, Edit, Write, Skill, Agent (a subagent with Glob and Bash), a slow Bash command and `bun test`. Its agent and its repository are `builtinsAgent` and `builtinsFiles` in `tests/live/sandbox-agents.ts`.

It needs the plan token, the sandbox image and Podman. Its spend cap is 0.80 USD, and the run of 2026-12-05 cost about 0.10 USD:

```sh
AGENTS_LIVE_PLAN_TOKEN_FILE=<path> bun run scripts/record-sandbox.ts
```

The script also prints the growth of the live output files in the container, as a check of the command prefix (`sandbox/live-output`).
