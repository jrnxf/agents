# The entry points

Status: planned.

Wave 4. Spec: [automations](../spec.md), section 5.15.

## What

1. A row "Automations" at the top of the thin sidebar, beside Needs you, with no count. On the phone: a row at the top of the home list.
2. A screen row in `web/src/components/nav.ts`, with the id `automations`.
3. The key ⌘⌥S in `web/src/lib/keys.ts`, with a menu item in the shell.
4. The palette: "Automations" in "Go to", the commands "New automation" and "Pause all automations", and "Run now: <name>" when the owner types a name.
5. The palette reads a typed sentence into one row with what it understood and the next time. Enter creates it, and ⌘Enter opens the form.

## Why

One click, one key and one sentence must each reach automations.

## Acceptance check

- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "the key of Automations types a character in a text field"

## Dependencies

The Automations page. The sentence draft.
