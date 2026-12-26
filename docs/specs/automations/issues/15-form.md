# The form

Status: planned.

Wave 4. Spec: [automations](../spec.md), section 5.15.

## What

1. The create and edit form, as the approved mock "Say it, then check it": the sentence field, the summary with the next three times, then "Customize" with each field in the groups of a settings page.
2. The fields: kind, name, prompt, schedule (Once, Hourly, Daily, Weekdays, Weekly, Custom), time zone, repository or folder, run place, result place, quiet runs, permission mode, limits.
3. Hourly: every 1, 2, 3, 4, 6, 8 or 12 hours, a time window (From, to) and day buttons. Custom: a cron rule in a mono field, with the rule in words and the next three times under it.
4. A field that the sentence set and a field that took a default carry different quiet marks.
5. A reminder hides the fields that only a run needs.
6. A mode wider than the owner's default is disabled, with "Wider than your default mode". A runner that is not paired is listed and disabled.
7. The limit message of spec section 5.10, with "Make it every hour" and "Change your limits".
8. The phone: one column, the summary as a top card.

## Why

A change of one field must not need a new sentence, and the owner must be able to check the whole automation in one read.

## Acceptance check

- The form matches its mock at desktop and phone width, light and dark.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a change of a field leaves the old summary in view"

## Dependencies

The API. The sentence draft.
