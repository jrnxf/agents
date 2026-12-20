# Spec: the runner on the Mac

Status: not written. The owner's question round for it is open (the permission mode of a new thread, the life of the runner, sleep during a turn, a turn cut by a restart). This folder holds only the first task of the runner build, which the owner set before the spec.

## The owner's pick that sets the first task

In the review of the list of specs on 2026-12-19, the owner picked "a trial first" for Effect: the first task of the runner build writes the queue of a thread two times, plain and with Effect, against the same tests. The result decides for the runner. The wire stays plain in each case (decision 0011).

The queue of a thread does not depend on the four open questions: each one is about the process, the Mac or a cut turn, not about the order of the commands of one thread.

## Issues

| Issue | What it builds |
|---|---|
| [01](issues/01-queue-trial.md) | The queue of a thread, two times, against one set of tests, and the numbers that compare them |
