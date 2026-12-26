# The Automations section of Settings

Status: planned.

Wave 4. Spec: [automations](../spec.md), sections 5.10 and 5.15.

## What

1. A section "Automations" in the settings dialog, as the approved mock: the group "Limits" and the group "Defaults for a new automation".
2. It reads and writes `/v1/automations/settings`.
3. "Change your limits" of the limit message opens the dialog at this section.

## Why

The limits are the owner's own defaults, so the owner must be able to change them.

## Acceptance check

- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a lower limit leaves an automation that breaks it with no notice"

## Dependencies

The API. The settings dialog of decision 0022, which is a build of its own.
