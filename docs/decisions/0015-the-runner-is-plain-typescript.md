# 0015: The runner is plain TypeScript

Status: the owner picked the option on 2026-12-20, from the result of the trial of decision 0014, decision 6.

## Question

Decision 0014 set a trial before the runner build: write the queue of one thread two times, in plain TypeScript and in Effect 4, against one test file. Which one does the runner use?

## The data

The trial, in PR 429, on 2026-12-20, measured before the Effect version was removed. Both versions passed the same 11 tests.

| | Plain | Effect 4.2.1 |
|---|---|---|
| Lines of code, no tests, no blanks or comments | 173 | 217 (+25%) |
| Tests that need a clock, of 11 | 1 | 1 |
| Tests that wait on real time | 0 | 0 |
| Defects that an independent review found | 3, all in both versions | 4: the same 3, and 1 in Effect only |
| Lines in the tests to open the version | 10 | 15, with a runtime bridge to promises |
| Size in `node_modules` | 0 | 86 MB, as a dev dependency |

The defect in Effect only: a call that is interrupted loses a turn that the driver already started. Retries and time-outs make that happen, and those are the features that were to favor Effect.

## Decision

**The runner is plain TypeScript.** The Effect version and the `effect` dev dependency were removed before PR 429 merged.

## The options

| Option | Why it lost, or won |
|---|---|
| Plain TypeScript | Picked. Fewer lines, one defect fewer, no runtime bridge. The wire and the driver stay plain in each case (decision 0011), so each Effect call would sit behind a promise bridge |
| Effect 4 | Its one clear gain in the trial, a state that stays as it was when a call fails, took 8 lines in plain |
| A second trial on a part with retries and processes, before a pick | One module is a small sample, and the trial did not measure supervised processes. The owner picked without it |

## What can reverse it

A runner part with retries, time-outs and supervised processes that proves hard to get right in plain TypeScript. Effect can then come in for that one part, behind the same plain interface.
