# A parent folder at mode 000 or 644 may list rows that git status does not

Status: open. Found in the review of PR 794. Measure first. Not built.

Spec: [the thread protocol](../spec.md), section 5.3, the changes of the place.

## What happens

A change read handles a folder that it cannot search: it lists the rows of git with no counts (`runner/thread/changes.ts:1018-1060`, `unreadable` at `:1160`). The test "lists the changes with no counts when git cannot read a file or a folder" covers a folder at mode 644 (`runner/thread/changes.test.ts:148-175`).

The review of PR 794 found a case with a parent folder at mode 000 or 644. The read may then list `sub/.gitattributes` and a file under it, such as `sub/f.dat`. `git status` lists nothing. The rows are extra. No row is hidden. This is not measured on main.

## Why

The owner sees changes that do not exist. Each one is a file that git does not count as changed.

## What to do

1. Measure first. Build the case in a test repository, with a `.gitattributes` and a binary file in a folder. Set the folder to mode 000, then to mode 644. Compare the read with `git status`.
2. If the extra rows show, drop the rows that `git status` does not list in that case.
3. If they do not show, close this issue with the result.

## Acceptance check

- In both modes, the read lists the same paths as `git status`, plus the rows that the existing tests expect.
- `bun preflight` passes.

## Tests

Add a test only if step 1 shows the rows. Then add one runner test in `runner/thread/changes.test.ts`, bug name "a folder at mode 000 lists sub/.gitattributes when git status lists nothing".

## Dependencies

None.

<!--
Sources of each fact:
- The read of a folder that it cannot search: read, runner/thread/changes.ts:1016-1060 and :1160 on origin/main 78884c641.
- The test of a folder at mode 644: read, runner/thread/changes.test.ts:143-175 on origin/main 78884c641.
- The extra rows: from the review of PR 794. Not measured.
-->
