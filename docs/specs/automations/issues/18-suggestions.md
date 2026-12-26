# The suggestions

Status: planned.

Wave 4. Spec: [automations](../spec.md), section 5.16.

## What

1. A JSON file with the eleven suggestions of spec section 5.16, and a zod schema for it. A test checks the file against the schema, the limits and the list of tools that a thread has.
2. The grid of the page shows the four that the owner does not have yet, and "See all 11" opens the full list. The number is the count of the file, not a fixed text.
3. A suggestion fills the sentence field. It makes nothing by itself.
4. The prompt of the worktree suggestion holds the five rules of spec section 5.16.

## Why

A suggestion is data, so a new one needs no code.

## Acceptance check

- `bun preflight` passes.

## Tests

1. "a suggestion names a tool that a thread does not have"
2. "the worktree suggestion removes the worktree of a thread, and the thread refuses the next message"

## Dependencies

The Automations page.
