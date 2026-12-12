# The agent page outcomes

Wave 2. Spec: [run outcomes](../spec.md), section 5.6.

## What

1. Build two real mocks with the live numbers of builder and ci-triage: a strip at the top of the Runs tab, and an Outcomes tab. Show them on a rally page, one pick per idea. Label each demo-only control in the neutral greys of the page.
2. Wait for the owner's pick.
3. Build the picked one in `web/src/routes/agent.tsx`, with TanStack Query on `GET /api/agents/:id/outcomes`.
4. The window control: 7d, 30d, all, with the default of decision 3.
5. A skeleton in the shape of the final layout while the numbers load. No "Loading..." text, and no layout shift.
6. Times in the short form with no space (`53h`), `—` for dollars per merged pull request with 0 merged, handoffs as `offered / taken`.

## Why

The owner did not see the merge rate, the wait on approvals or the handoffs of an agent (spec facts 4, 11, 8).

## Acceptance check

- The builder page and the ci-triage page show the numbers of spec section 8, on a local build with a copy of the live data.
- One or two screenshots in the pull request, at phone and desktop width.
- `bun preflight` passes.

## Tests

None. A browser test of the numbers scores under 60: the numbers are tested at the query level in the outcome numbers task.

## Dependencies

The outcome numbers and the API. The owner's pick of a mock.
