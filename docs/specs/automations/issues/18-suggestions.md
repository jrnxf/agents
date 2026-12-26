# The suggestions

Status: planned.

Wave 4. Spec: [automations](../spec.md), section 5.16.

## What

1. A JSON file with the ten suggestions of spec section 5.16, and a zod schema for it. A test checks the file against the schema, the limits and the list of tools that a thread has.
2. The grid of the page shows the four that the owner does not have yet, and "See all 10" opens the full list.
3. A suggestion fills the sentence field. It makes nothing by itself.

## Why

A suggestion is data, so a new one needs no code.

## Acceptance check

- `bun preflight` passes.

## Tests

1. "a suggestion names a tool that a thread does not have"

## Dependencies

The Automations page.
