# Task log

One line for each finished task (runbook section 7).

| Task | Model | Effort | Wall-clock minutes | Passed at first try | Second try model |
|---|---|---|---|---|---|
| C1 | `claude-sonnet-5-5` | default | 7 | yes | none |
| C1b | `claude-sonnet-5-5` | default | 10 | yes | none |
| C1c | `claude-sonnet-5-5` | default | 4 | yes | none |
| C2 | `claude-sonnet-5-5` | default | 6 | yes | none |
| C4 page | `claude-sonnet-5-5` | default | 8 | yes | none |
| T01 | `claude-sonnet-5-5` | default | 1 | yes | none |
| T02 | `claude-sonnet-5-5` | default | 2 | yes | none |
| T03 | `claude-sonnet-5-5` | default | 2 | yes | none |
| T04 | `claude-sonnet-5-5` | default | 1 | yes | none |
| T05 | `claude-sonnet-5-5` | default | 3 | yes | none |
| T06 | `claude-sonnet-5-5` | default | 2 | yes | none |
| T07 | `claude-opus-5-5` | high | 8 | yes | none |
| T08 | `claude-opus-5-5` | high | 19 | yes | none |
| T09 | `claude-opus-5-5` | high | 13 | yes | none |
| T10 | `claude-opus-5-5` | high | 19 | yes | none |
| T11 | `claude-opus-5-5` | high | 12 | yes | none |
| T12 | `claude-sonnet-5-5` | default | 3 | yes | none |
| T13 | `claude-sonnet-5-5` | default | 4 | yes | none |
| T14 | `claude-sonnet-5-5` | default | 10 | yes | none |
| T15 | `claude-sonnet-5-5` | default | 5 | yes | none |
| T16 | `claude-sonnet-5-5` | default | 4 | yes | none |
| T17 | `claude-sonnet-5-5` | default | 12 | yes | none |
| T18 | `claude-fable-5-2` | high | 29 | yes | none |
| T19 | `claude-sonnet-5-5` | default | 10 | no | claude-sonnet-5-5 |
| T20 | `claude-sonnet-5-5` | default | 4 | yes | none |
| T21 | `claude-sonnet-5-5` | default | 18 | no | claude-sonnet-5-5 |
| T22 | `claude-sonnet-5-5` | default | 5 | yes | none |
| T23 | `claude-sonnet-5-5` | default | 12 | no | claude-sonnet-5-5 |
| T24 | `claude-sonnet-5-5` | default | 7 | yes | none |
| T25 | `claude-opus-5-5` | high | 36 | yes | none |
| T26 | `claude-opus-5-5` | high | 43 | yes | none |
| T27 | `claude-opus-5-5` | high | 27 | yes | none |
| T28 | `claude-fable-5-2` | high | 31 | yes | none |
| T29 | `claude-fable-5-2` | high | 15 | yes | none |
| T30 | `claude-opus-5-5` | high | 28 | yes | none |
| T31 | `claude-opus-5-5` | high | 29 | yes | none |
| T32 | `claude-opus-5-5` | high | 11 | yes | none |
| T33 | `opus` | high | 35 | yes | none |
| T37 | `claude-sonnet-5-5` | default | 25 | yes | none |
| T39 | `claude-sonnet-5-5` | default | 8 | yes | none |
| T42 | `claude-sonnet-5-5` | default | 5 | yes | none |
| T43 | `claude-sonnet-5-5` | default | 5 | yes | none |
| T44 | `sonnet` | default | 8 | yes | none |
| T45 | `sonnet` | default | 10 | yes | none |
| T46 | `sonnet` | default | 6 | yes | none |
| T34 | `sonnet` | default | 7 | yes | none |
| T47 | `sonnet` | default | 23 | yes | none |
| T38 | `fable` | high | 26 | yes | none |
| T40 | `fable` | high | 14 (second run; the first run was stopped and not timed) | yes | none |
| T35 | `sonnet` | default | 10 | yes | none |
| T36 | `sonnet` | default | 9 | yes | none |
| T48 | `sonnet+fable` | medium+high | 66 | yes | none |
| T49 | `sonnet` | medium | 9 | yes | none |
- Checkpoint notify: /code-review high found 10, 2 already fixed, 8 fixed by sonnet (9 min). check: 1219 unit, 89 e2e.
- Checkpoint budget: /code-review high found 10, all fixed by sonnet (12 min). check: 1228 unit, 91 e2e.
| T41 | `sonnet` | medium | 53 | yes | none |
- Checkpoint D: /code-review high found 10, all fixed by sonnet (45 min), plus 3 flaky tests. check: 1250 unit, 243 e2e. Criterion 23 waits for the owner.
- M4 below. Its task ids repeat those of V1 above, so each line starts with "M4". Minutes come from the thread run times.
| M4 T01 | `claude-opus-5-5` | high | not timed (built in the plan thread) | yes | none |
| M4 T02 | `claude-opus-5-5` | high | 17 | yes | none |
| M4 T03 | `claude-sonnet-5-5` | default | 15 | yes | none |
| M4 T04 | `claude-sonnet-5-5` (the task line says `claude-opus-5-5`) | default | 35 | yes | none |
| M4 T05, the decision record only | `claude-opus-5-5` | high | 6 | yes | none |
| M4 T05, the proxy code | `claude-opus-5-5` | high | 19 | yes | none |
| M4 the Schedule toast fix, outside the task list | `claude-sonnet-5-5` | medium | about 7 | yes | none |
| M4 checkpoint: sandbox, the review fixes | `claude-opus-5-5` | high | about 15 | yes | none |
| M4 T06 | `claude-sonnet-5-5` | default | 12 | yes | none |
| M4 T07 | `claude-opus-5-5` | high | about 15 | yes | none |
| M4 T08 | `claude-sonnet-5-5` | default | about 40 | yes | none |
| M4 T09 | `claude-opus-5-5` | high | about 20 | yes | none |
| M4 T10 | `claude-opus-5-5` | high | about 20 | yes | none |
| M4 T11 | `claude-sonnet-5-5` | default | about 33 | yes | none |
| M4 T12 | `claude-opus-5-5` | high | 18 | yes | none |
| M4 workspace checkpoint: the review findings are fixed | `claude-opus-5-5` | high | about 35 | yes | none |
| M4 T14 | `claude-sonnet-5-5` | default | about 22 | yes | none |
| M4 T13 | `claude-sonnet-5-5` | default | about 36 | yes | none |
| M4 T17 | `claude-opus-5-5` | high | about 40 | no | none |
| M4 T18a | `claude-sonnet-5-5` | not recorded | about 10 | yes | none |
| M4 T20 | `claude-fable-5-2` | high | about 16 | yes | none |
| M4 T21 | `claude-fable-5-2` | medium | about 30 | no | none |
| M4 T22 | `claude-sonnet-5-5` | not recorded | about 25 | no | none |
