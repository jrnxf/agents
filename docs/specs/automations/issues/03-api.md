# The API

Status: planned.

Wave 1. Spec: [automations](../spec.md), sections 5.9, 5.10 and 5.14.

## What

1. The routes of spec section 5.14 in `platform/http/routes/automations.ts`. A device credential or a runner credential opens each.
2. `POST` and `PATCH` check the trigger, the limits, the twin rule of spec section 5.12 and the mode rule of spec section 5.9. A refusal answers 400 with a code and a sentence for the owner.
3. The settings of spec section 5.10 (`GET` and `PATCH /v1/automations/settings`), stored in the service.
4. A change of the list reaches open apps through the event stream of today, so the page updates with no reload.
5. Add the cold-load reads of the page to the preload list (`platform/http/page-reads.ts`).

## Why

The page, the form and the thread tools all write through one checked door.

## Acceptance check

- The bug tests below pass.
- `bun preflight` passes.

## Tests

1. "an automation runs in a wider mode than the owner's default"
2. "a deleted automation still fires"
3. "a restore brings back an automation with no job"
4. "a device without a credential reads the automations"

## Dependencies

The automation store.
