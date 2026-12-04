# The scratch test of design B

Design B of the M4 spec runs `claude` inside the Podman sandbox. This test checks, before the build, that the parts of the design work together. It is research code and not part of the service.

Result, 2026-12-04: all six checks pass. Three of them found a point that the build must handle. See "What the build must handle".

## Run it

```
bun research/sandbox-scratch/scratch.ts <check> [out dir]
```

The checks are `markers`, `hosttool`, `resume`, `cap`, `bare` and `memory`. Each one writes `notes.txt`, `transcript.jsonl` and `proxy.log` into the out folder.

It needs:

- the image `localhost/agents-bench:2` and the golden volumes of the tool bench (`research/tool-bench/`);
- a plan token in `~/.config/agents-bench/plan-token`. Only `capproxy.ts` reads it, on the host. The container gets a placeholder.

Env of a run: `SCRATCH_TASK` picks the bench task of the memory check. `CAP_STATUS` sets the HTTP status of a refusal for the request cap, and `CAP_MODELS` the allowed models of the cap check.

## Setup of the runs

`claude` 2.1.332 from the image, the agent SDK 0.3.332 on the host, the model `claude-sonnet-5-5`. The container has 2 GiB of memory, 4 processors and a limit of 2048 processes. It has no network: its only way out is the socket of `capproxy.ts`. `claude` starts through `podman exec`, in `/work/repo`, with `settingSources: ["project"]`, `strictMcpConfig`, `skills: "all"` and the permission mode `bypassPermissions`.

## Results

| Check | Result |
|---|---|
| markers | Pass. The marker word of the `CLAUDE.md`, of a subagent (`.claude/agents/`) and of a skill (`.claude/skills/`) each reached the answer. The skill word needs the `Skill` tool in `tools`: without it the model sees the skill in its list and cannot load it |
| host tool | Pass. A tool of an in-process SDK server on the host works from `claude` in the container. The host took the commit as a bundle and kept its SHA, the same as the HEAD of the sandbox. A later commit in the sandbox did not move the ref of the host |
| resume | Pass, with a cleanup. After a SIGKILL of the host side of `podman exec` during a Bash call, `claude`, its shell and the command were all still alive in the container. After a kill of those processes, the session resumed from its file in the volume. The model looked at the workspace first, ran the command again, and finished the task |
| cap | Pass. With one allowed model, a run made 3 model requests with no refusal: `claude` asked for no other model. The 4th request was refused, and the run ended in 5 s with the message of the proxy in its result. A model that is not on the list is refused at the first request |
| bare | Confirmed. `claude --bare` with only `CLAUDE_CODE_OAUTH_TOKEN` prints "Not logged in" and sends no request. Without `--bare`, a placeholder works in either variable. `ANTHROPIC_API_KEY` works with and without `--bare` |
| memory | Pass. 11 runs of 7 bench tasks had no memory kill. One JavaScript task came close to the limit. See the table below |

### The credential variable

One call of `claude -p` for each row. The proxy logs the name of the credential header that arrived, never its value. It replaces the header with the plan token in each case.

| Start | Placeholder in | Result | Header that `claude` sent |
|---|---|---|---|
| `claude` | `ANTHROPIC_API_KEY` | Answer | `x-api-key` |
| `claude` | `CLAUDE_CODE_OAUTH_TOKEN` | Answer | `authorization` |
| `claude --bare` | `ANTHROPIC_API_KEY` | Answer | `x-api-key` |
| `claude --bare` | `CLAUDE_CODE_OAUTH_TOKEN` | "Not logged in", exit 1 | No request |

### The status of a refusal

The cap check ran with three statuses for the refusal of the 4th request.

| Status | Requests that `claude` sent after the cap | Text of the result |
|---|---|---|
| 402 | 1 | "API Error: 402 This run used its 3 model requests." |
| 403 | 1 | "Failed to authenticate. API Error: 403 This run used its 3 model requests." |
| 400 | 6: `claude` tried again 5 times | "API Error: 400 This run used its 3 model requests." |

In each case the result message has `subtype: "success"` with `is_error: true`.

### Memory

Each run is one bench task. The model solved 10 of the runs in 1 to 2 minutes and 4 to 15 turns. The sympy run did not end: the model ran a long test suite, and the test stopped the run at its limit of 30 minutes. The peak is `memory.peak` of the cgroup, which counts the file cache. The process memory is the largest `anon` value of `memory.stat` in samples 2 s apart, so the true value can be higher. "-" means the run had no sampler. The limit is 2.00 GiB.

| Task | Language | Peak with file cache | Process memory | Processes and threads | Memory kills |
|---|---|---|---|---|---|
| babel-scope-rename-shorthand | JavaScript (jest) | 2.00 GiB, 1.92 GiB | 1.68 GiB | 128 | 0 |
| vue-rename-extend | JavaScript (vitest) | 1.28 GiB, 1.24 GiB | 1.13 GiB | 58 | 0 |
| pydata__xarray-6992 | Python | 0.55 GiB, 0.55 GiB | 0.49 GiB | 45 | 0 |
| sphinx-doc__sphinx-9461 | Python | 0.53 GiB | - | 24 | 0 |
| sympy__sympy-16597 (30 minutes) | Python | 0.39 GiB | - | 29 | 0 |
| pytest-dev__pytest-10356 | Python | 0.24 GiB, 0.20 GiB | - | 23 | 0 |
| django__django-13344 | Python | 0.22 GiB | - | 32 | 0 |

A session of `claude` with no command used 0.14 to 0.26 GiB (the peak of the markers check).

## What the build must handle

1. Recovery must kill before it resumes. A kill of the host side of `podman exec` leaves `claude` alive in the container, with its command. An orphan `claude` can go on and call the model. The spec already has this step (`Sandbox.kill` before the resume), and this test shows that it is needed.
2. The `Skill` tool must be in the `tools` list. `skills: "all"` alone is not enough.
3. The proxy should refuse with status 402. Status 400 makes `claude` send the request 5 more times, and status 403 puts "Failed to authenticate" before the message.
4. The executor must not trust the `subtype` of the result. A run that ends at the cap has `subtype: "success"` and `is_error: true`. The record of the proxy on the host is the source for the reason.
5. Never start `claude` with `--bare` when the placeholder is in `CLAUDE_CODE_OAUTH_TOKEN`. Both variables work without the flag.
6. 2 GiB is tight for a JavaScript test suite with parallel workers. The babel task used 1.68 GiB of process memory with 4 processors. No run was killed. The spec default of 2 processors gives fewer workers, and that case has no measure.

## What the test does not cover

- A long session with many turns. One run took 30 minutes and peaked at 0.39 GiB, and most of that time was one test suite. No other run took more than 2 minutes or 15 turns, so the growth of the `claude` process over many turns has no measure.
- The process limit of 512. The runs had a limit of 2048, and the largest count was 128.
- The permission mode `default` with a hook, and the wait of an `ask` tool. The runs used `bypassPermissions`.
- The `claude_code` system prompt preset with added lines. The runs set no system prompt.
- A background command. In one early run of the resume check, the resumed model started its command with `run_in_background` and ended its turn before the command ended. What the runner does with such a command is open.
- The bench clone is shallow, so the host tool check copies the shallow list to the host repository before the import. In the real design the workspace is a clone of the host mirror.

One more fact for a later test: the Bash tool of `claude` 2.1.332 refuses a foreground `sleep 40 && ...`, so the resume check uses `timeout 40 tail -f /dev/null`.
