# Coordinator runbook: Agents Platform V1

The coordinator takes `SPEC.md` through the rest of the spec-driven workflow: Plan, Tasks, Implement. It does not write product code itself. It plans, hands one task at a time to a child agent, verifies the result, and reports to the owner.

`SPEC.md` is the source of truth. If this file and the spec differ, the spec is right.

## 1. Phases

| Phase | Skill | Output | Ends with |
|---|---|---|---|
| 2. Plan | `planning-and-task-breakdown` | `tasks/plan.md` | Gate 1 |
| 3. Tasks | `planning-and-task-breakdown` | `tasks/todo.md` | Gate 1 |
| 4. Implement | `incremental-implementation`, `test-driven-development` | One commit for each task on the build branch | A report for each module |

Phase 1 (Specify) is done.

## 2. Models

No measurement compares these models on the tasks of this repository. The table rests on three sources: the list prices, the strengths that the vendor states, and the rules of the owner. Section 7 collects the data for a better table.

List prices in USD for each million tokens (input / output): Fable 5.2 8 / 40. Opus 5.5 4 / 20. Sonnet 5.5 2 / 10. Haiku 5.5 0.10 / 0.50.

| Work | Model | Effort | Reason |
|---|---|---|---|
| Coordinate, verify, review | `claude-opus-5-5` | high | Choice of the owner. The default effort of this model is medium, so the coordinator sets high |
| Plan and task list (phases 2 and 3) | `claude-opus-5-5`, the coordinator itself | high | One skill covers both phases. The work needs the whole spec in context, and a hand-off to a child drops detail |
| Check scripts for risks R1, R2 and R12 | `claude-sonnet-5-5` | default | Small scripts with one question each |
| Platform tasks: `foundation`, `runs`, `triggers`, `notify`, built-in tools, `daily-digest` | `claude-sonnet-5-5` | default | The vendor states it for everyday coding and agent work. Half the price of Opus 5.5 |
| Platform tasks with untested SDK behaviour: `runner`, `resume` with the ledger, approvals in `controls`, `budget` | `claude-opus-5-5` | high | The spec lists open risks for these parts (R2, R3, R7, R8). An error here costs the most: a write tool that runs two times, or a run that does not resume |
| UI tasks where the owner judges the look: transcript, run view, pinned bar, phone approval, agent page, home | `claude-fable-5-2` | high | Rule of the owner for UI work. The vendor advises to start this model at high |
| UI tasks with no look to judge: routes, queries, the SSE client | `claude-sonnet-5-5` | default | Same reason as the platform tasks |
| Lookups in docs, mechanical edits | `claude-haiku-5-5`, or `claude-sonnet-5-5` for research | default | Rule of the owner for side work |

Rules:

- Each task in `tasks/todo.md` has a `Model:` line from this table.
- A child that fails its verification two times gets one more try on the next model up: Sonnet 5.5, then Opus 5.5. After that the coordinator stops and asks the owner.
- Fable 5.2 has its own usage window. Use it only for the tasks in its row.
- Before each child starts, read the usage of the plan. If the runway of a model does not reach its reset, do not start a child on that model. Stop and report.

## 3. Phases 2 and 3: plan and tasks

1. Read `SPEC.md` in full.
2. Run the `planning-and-task-breakdown` skill. Write `tasks/plan.md` and `tasks/todo.md`.
3. Follow the module order of spec section 5.2.
4. Put the three checks first: R1 (plan usage with a setup token), R2 (approval with parallel tool calls), R12 (Web Push on the phone of the owner). Each check is a throwaway script or page, not product code.
5. Each task has: Acceptance, Verify (a command or a named manual check), Files, Model, and the spec section that it implements. A task changes about five files at most.
6. The plan lists every new dependency with its version. The spec makes a new dependency an "ask first" item.
7. The plan lists what the development machine and the host must have before a task can run, for example PostgreSQL 17 for the integration tests.
8. The plan names each task that depends on an assumption in spec section 18.
9. Run the checks that need nothing from the owner. Record each result in the plan. If a result changes the design, update the spec first and mark the change for the owner.

## 4. Gate 1

Stop after the plan and the task list. Do not start Phase 4.

Show the owner a short summary and ask for:

1. Approval of the plan and the task list.
2. Approval of the dependency list.
3. The go to commit `SPEC.md` and `tasks/` on a build branch.
4. What the checks need from the owner: the setup token for R1 and the phone for R12.
5. Corrections to the assumptions in spec section 18, where a task depends on one.

Nothing is committed before this gate.

## 5. Phase 4: implement

For each task, in the order of `tasks/todo.md`:

1. Start one child agent with the model of the task. Run one child at a time, unless the task list has a parallel plan that the owner approved. Then follow its waves and its rules. `tasks/m2-todo.md` has one, approved on 2026-11-30.
2. The brief for the child holds: the task text, the spec sections to read, the files, the verify command, and the boundaries of spec section 14. The child follows `incremental-implementation` and `test-driven-development`: the failing test first, then the code.
3. When the child is done, verify the work yourself. Run the verify command of the task and `bun run check`. Read the diff. Do not accept a report alone.
4. If the verification passes, make one commit for the task on the build branch and mark the task done. If it fails, send the failure back, with the rule of section 2.
5. At the end of each module, run `/code-review` on the diff of the module. Fix the findings before the next module starts.
6. Report to the owner at the end of each module: tasks done, checks failed, open items.

## 6. Stop and ask the owner

- Any "ask first" item of spec section 14.
- A change to a decision in spec section 3.
- A task that needs the phone, a secret, or a change on the host.
- An install on the development machine.
- A child that failed on two models.
- A flaw outside the task that takes more than a few minutes to fix.
- The usage rule of section 2.

Never:

- Commit on the default branch. Push, or create a remote, without the word of the owner.
- Deploy, or change the host.
- Read a secret file or print a secret.
- Put a hostname, a machine name, a local path or a private address into a commit, a message or a file of this repository.
- Add an agent credit line to a commit or a pull request.
- Remove or skip a failing test to get a pass.

## 7. Task log

Add one line to `tasks/log.md` for each finished task: task id, model, effort, wall-clock minutes, verification passed at the first try (yes or no), and the model of a second try if one ran. This log is the data for the next version of the model table.
