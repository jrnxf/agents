# The issue tracker

A build plan lives in the repository, not in GitHub issues.

## The layout

```text
docs/specs/<build>/
  spec.md
  issues/
    01-<slug>.md
    02-<slug>.md
```

- `spec.md` holds the goal, the facts, the owner's decisions, the waves and the "done when" list.
- Each file in `issues/` is one task, and one pull request. Its number gives the order only.
- An issue file says what to do, why, the acceptance check, the bug name of each test, and its dependencies.

## Rules

- Open no GitHub issue for a task of a build.
- A pull request names its issue file.
- When a task changes its plan, its pull request updates its issue file.
