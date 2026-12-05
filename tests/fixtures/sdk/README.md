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

No recording calls `pr.open` yet.

## Record again

Each name is one scenario of `scripts/record-sdk.ts`. The script runs real queries under the stored Claude login of the machine. With no name it records every scenario.

```sh
bun run scripts/record-sdk.ts tool-call defer-allow
```

The script scrubs each stream and refuses to write a file with a leak. Read the new files before you commit them. A new recording also holds a new 7-day reset time, which some tests compare with their own clock.
