# The Mac app pairs a hub and reaches it through the main process

Status: not built.

Wave 4. Spec: [sign-in and pairing](../spec.md), sections 5.7 and 5.11 (Settings → Hub), questions 2 and 3 of section 7, and "done when" items 4 and 9. The owner's pick: section 6.1.3.

## What

1. Settings → Hub in the shell. With no hub: "Pair a hub", with two fields, the URL of the hub and the pairing code. A pasted link fills both.
2. The main process reads `GET /v1/info` of the URL, checks that the kind is `hub`, and shows its name: "Pair with agents-hub?"
3. It redeems the code with `{ code, kind: "device", client: "mac-app", name }`. The name is "Agents on <computer name>".
4. It keeps the credential, the URL and the id of the hub with `safeStorage`, in a file of the user data folder of the app. The renderer never gets the credential.
5. With the device credential, it makes a pairing of the kind `runner` and sends its code and the hub URL to its own runner with `PUT /v1/hub` (issue 09).
6. A handler for `app://app/hub/` in `desktop/main/scheme.ts`, beside `/runner/`. The same checks hold: `initiatorOrigin` must be `app://app`, the `Sec-Fetch-Dest` list, `Content-Security-Policy: sandbox` and `nosniff` on each answer, and a close of the answer closes the request. The handler adds `Authorization: Bearer <credential>` and `Protocol-Version`, and sends the request over HTTPS with a Node `http.Agent` of its own.
7. With a hub, Settings → Hub shows its name and URL and the state of the device and of the runner: "This Mac is paired. The runner line is open." "Leave the hub" signs out the device and sends `DELETE /v1/hub` to the runner.
8. A 401 from the hub, or a runner state `refused`, shows "The hub removed this Mac. Pair again." with the button "Pair again".
9. Spec section 7, question 3: open 8 streams through `app://app/hub/` and record whether the 7th and the 8th wait. Write the result in the pull request.
10. Spec section 7, question 2: build the app twice in a row with an ad-hoc signature and record whether the second build prompts for the Keychain. If it prompts, keep the credential in a file of mode `0600` until the app has a Developer ID signature, and record that in spec section 5.7.
11. The desktop shell spec section 5.4 loses two lines: the hub origin in the CORS answer, and the hub origin in `connect-src` and `img-src`. That spec takes the change in its own docs change, before or with this issue (sign-in spec section 5.7).

## Why

The hub credential reads every thread and every host run, so it gets the stronger store (spec section 5.7). The main process serves the hub as it serves the runner today. So the hub needs no CORS answer for the app, the page needs no hub origin in `connect-src`, and the credential never enters the renderer, where a script that a message injects could read it.

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**One credential for each device and each runner.** Two devices never share one. So the owner removes one device and the others keep working."
- "**The hub keeps no secret it can give back.** It stores a SHA-256 digest of each credential and each pairing code. A list shows metadata only."
- "**A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send."
- "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."
- Spec section 5.7: "The renderer never gets the credential." "The runner credential never passes through the app."

Checks:

- The Mac app pairs a hub from one pasted link, and its runner shows `paired` in `GET /v1/hub`. ("Done when" item 4.)
- The renderer holds no credential: a test reads each storage of the window and finds none. The test reads `localStorage`, `sessionStorage`, IndexedDB, the cookies of the session and the globals of the preload. ("Done when" item 4.)
- A request to `app://app/hub/` from an initiator other than `app://app` gets the refusal of `desktop/main/bridge.ts`.
- The two measures of items 9 and 10 are in the pull request, with their numbers.
- `bun preflight` passes, and `bun run test:desktop` passes. ("Done when" item 9.)

## Tests

1. Desktop test: "the renderer holds the hub credential". It belongs in `desktop/e2e/` beside `bridge.spec.ts`, and it runs in `bun run test:desktop`. It is the one proof of the main reason for the pick of section 6.1.3.
2. "a request to app://app/hub/ from another initiator reaches the hub"
3. "Leave the hub leaves the runner paired"

## Files

New: `desktop/main/hub.ts` (the store and the pairing), `desktop/main/hub-bridge.ts` or a hub part in `desktop/main/bridge.ts`, `desktop/preload/hub.ts`, a desktop test in `desktop/e2e/`. Changed: `desktop/main/scheme.ts`, `desktop/main/index.ts`, `desktop/main/ipc.ts`, `desktop/preload/index.ts`, `desktop/test/fake-runner.ts` (the three hub paths), `web/src/routes/settings.tsx` (Settings → Hub), `chat/client/threads/sources.ts` (the base URL `app://app/hub`).

## Dependencies

Issues 03, 05 (the redeem), 07 (`POST /v1/pairings` for the runner pairing) and 09 (the socket paths of the runner).
