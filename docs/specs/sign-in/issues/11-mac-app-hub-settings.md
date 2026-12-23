# Settings → Hub in the Mac app, and the two measures

Status: not built.

Wave 4. Spec: [sign-in and pairing](../spec.md), sections 5.7 ("Pair a hub" and the two "Not verified" notes) and 5.11 (Settings → Hub), questions 2 and 3 of section 7, and "done when" item 4.

## What

1. Settings → Hub in the shell (`web/src/routes/settings.tsx`). With no hub: "Pair a hub", with two fields, the URL of the hub and the pairing code. A pasted link fills both.
2. Before the redeem, the screen shows the name that `GET /v1/info` gave: "Pair with agents-hub?" Then it calls `pair` of issue 10.
3. With a hub: its name and URL, and the state of the device and of the runner: "This Mac is paired. The runner line is open." "Leave the hub" calls `leave` of issue 10.
4. After `pair` or `leave` succeeds, call `syncHubSource()` (`web/src/api/thread-sources.ts`, from hub copy issue 06). The thread lists then add or drop the hub source with no reload.
5. A 401 from the hub, or a runner state `refused`, shows "The hub removed this Mac. Pair again." with the button "Pair again".
6. Spec section 7, question 3: open 8 streams through `app://app/hub/` and record whether the 7th and the 8th wait. Write the result in the pull request.
7. Spec section 7, question 2: build the app twice in a row with an ad-hoc signature and record whether the second build prompts for the Keychain. If it prompts, change the store of issue 10 to a file of mode `0600` until the app has a Developer ID signature, and record that in spec section 5.7.

## Why

One step of the owner pairs both the Mac app and its runner (spec section 5.7). Two facts of the design were not verified when the spec was written. The spec asks the issue of the Mac app to measure them (spec section 7, questions 2 and 3).

## Acceptance check

The security rules of the spec that this issue keeps, word for word:

- "**A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send."
- Spec section 5.7: "The renderer never gets the credential."

Checks:

- The Mac app pairs a hub from one pasted link, and its runner shows `paired` in `GET /v1/hub`. ("Done when" item 4, its first half.)
- The screen never shows the credential. It shows the code only in its own field, before the redeem.
- The two measures of items 6 and 7 are in the pull request, with their numbers.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. "a pasted link fills only the code field"

## Files

Changed: `web/src/routes/settings.tsx` (Settings → Hub), `web/src/components/settings-row.tsx`, `desktop/main/hub.ts` (only if the Keychain measure moves the store to a file), `docs/specs/sign-in/spec.md` (section 5.7, only if the Keychain measure changes the store).

## Dependencies

Issue 10.
