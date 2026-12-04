# 0003: `claude` runs in the sandbox

Status: accepted by the owner on 2026-12-04, as a draft. The scratch test of the M4 spec (section 3.1) passed on 2026-12-04. Spec: M4 sections 5, 6.3 to 6.5, 6.11 and 6.12.

## Question

Where does the `claude` process of the coding agent run, and which tools does the model get?

- **Design A**, picked on 2026-11-30 and built: `claude` runs on the host. The model gets tools of the platform (`shell.run`, `fs.read`, `fs.search`, `fs.write`, `fs.edit`), and their handlers run each command in the Podman sandbox.
- **Design B**: `claude` runs inside the Podman sandbox, with its built-in tools.

## What changed since the first decision

1. The owner wants what the built-in harness reads from the target repository: its `CLAUDE.md`, its subagents and its skills. Design A has none of them, and would need a second build of each.
2. The owner wants no second copy of the built-in tools to keep current.
3. The tool bench ran on 2026-12-03 (Sonnet 5.5, 40 runs for each arm, hard tasks with a hidden check):

   | Arm | Pass rate | Median tokens for a run |
   |---|---|---|
   | The tools of design A | 33 % | 0.07 M |
   | The built-in tools, with `claude` in the sandbox | 38 % | 0.12 M |
   | The tools of design A under the built-in names | 30 % | 0.11 M |

   The gaps between the pass rates are within chance. So the bench shows no quality gain for the tools of the platform, and a higher token use for the built-in tools. It did not measure point 1: its sandbox arm had no subagent and no skill. The code and the report are on the branch `research/tool-bench`.
4. Two reads favored design B: the first by Fable, the second by Codex.

## Decision

**Design B.** The `claude` child of an agent with a workspace runs in the container of its run, in `/work/repo`, with the built-in tools, the project settings of the repository, and a strict MCP config.

The seven points of the second read, which the spec carries:

1. `pr.open`, the GitHub token and the model credential stay on the host. The approval of `pr.open` names the commit SHA that the host imported.
2. A model proxy on the host limits the endpoint, the model and the spend of each run.
3. The sign-in: see below.
4. `claude` starts at `/work/repo` with `settingSources: ["project"]` and a strict MCP config, with the Agent tool and the Skill tool on.
5. The per-call crash recovery goes away. The workspace stays as the stop left it, and the resumed session looks at it first.
6. A scratch test runs before the build. It ran on 2026-12-04, and its six checks pass.
7. `shell.run` and the `fs` tools go, with their tests, once the new path works.

## The sign-in

The owner picked on 2026-12-04: the plan token (from `claude setup-token`) stays on the host. The model proxy adds it to each request. The sandbox gets the address of the proxy and a placeholder where `claude` expects a credential.

| Option | Why it lost, or won |
|---|---|
| The plan token, added by the host proxy | Picked. The token never enters the sandbox, and the proxy can hold a hard spend cap. No API spend |
| The plan token in the env of the sandbox | Code in the sandbox could read a token that lasts one year, and send it to a host on the egress list. The proxy could hold no hard cap |
| An API key, added by the host proxy | The same safety as the pick. It costs API spend, and the coding agent would leave the plan pool |

The credential source is one setting of the proxy, taken from the `pool` of the agent. A switch to an API key is one word in the agent file.

Prior art:

- Local Docker Sandboxes keep the credential on the host. A proxy on the host "overwrites the auth header on HTTPS requests before forwarding", and "the agent sees only a sentinel like `proxy-managed`". The page lists the OAuth sign-in of Claude Code as supported. Source: [Docker Sandboxes, credentials](https://docs.docker.com/ai/sandboxes/configuration/credentials/), read on 2026-12-04.
- The vendor's guide shows a proxy outside the sandbox that adds the credential, with an API key. Source: [Secure deployment](https://code.claude.com/docs/en/agent-sdk/secure-deployment).

What does not support it: no vendor page shows the proxy with a plan token. The vendor's legal page says that developers "may not collect, store, or intermediate Claude.ai credentials or session tokens". The sentence is about apps for other users. The owner is the only user here, but the text does not say that personal use is exempt. Source: [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), as quoted in the note of the sign-in question.

## What design B gives up

| Loss | What limits it |
|---|---|
| The run transcript is no longer proof of what ran. The events come from a process in the sandbox, and code there can forge them | The service acts on no event. The file list on the approval card and the diff of the pull request come from the service, and they are the proof |
| Code in the sandbox can spend model quota through the proxy until the run ends | The spend cap of the run, the model list, and the time limit of the run |
| Crash recovery is coarser. A cut command has no result, and a deploy ends a long command | The workspace stays. A command holds no credential, so a second run of it changes only the workspace |

## Consequences

- The service takes every message of a sandbox as a request, and checks on its own side before it acts. The hook of the platform is no longer a border.
- The built-in tools pass no policy and no ledger. The host tools keep both.
- The sandbox image holds the `claude` binary, at the version of the pinned SDK. A bump of the SDK needs a new build of the image.
- The `claude` process counts in the memory and process limits of the sandbox.
- The web app shows the built-in calls in the terminal and diff blocks that were built for the tools of design A.
- The tools of design A stay in the code until a whole run passes on the new path. Then one task removes them.

## What can reverse it

A scratch check that fails with no fix: the `CLAUDE.md`, a subagent or a skill does not reach the model, a host tool does not work from the container, a session does not resume after a kill, or `claude` does not fit the memory of the sandbox. Design A is built and stays in the code until the removal task, so the way back is open until then.
