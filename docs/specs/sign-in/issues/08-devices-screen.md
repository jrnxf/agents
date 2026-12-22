# Settings → Devices, the pairing sheet, and a refused device

Status: built in the pull request of the branch `feat/sign-in-devices-screen`. Devices and "Pair a machine" show in the browser build. The shell shows them once it reads a paired hub (issue 10).

Wave 3. Spec: [sign-in and pairing](../spec.md), section 5.11. The owner's pick: section 6.1.2.

## What

1. Settings → Devices, a new group in `web/src/routes/settings.tsx`, shown when a hub is paired, in the shell and in the browser build. A row for each device: the name, the client icon (a laptop, a browser, a phone), "This device" on the current one, "Last used 2d ago" or "Now", and the last address. "Expired" in grey on an expired one.
   A name can still look blank: the schema of issue 03 refuses control and format characters, but a character such as U+3164 or U+2800 passes and draws nothing. So the row always shows the client icon and the date beside the name, and the pairing sheet and the push of issue 07 add the client after the name, so the owner can tell such a device apart.
2. The row menu: Rename (`PATCH /v1/devices/:id`) and Remove (`DELETE /v1/devices/:id`). The confirm of the last device says: "You will need the command line of the host to pair again."
3. "Pair a device" opens the pairing sheet: the QR code, the code in groups of four, Copy link, "9m left", then "Paired: Safari on iPhone" when a redeem used it. A line: "Open the link on the new device, or type the code in its sign-in page." The sheet reads `GET /v1/pairings/:id` to see the redeem. Closing an open sheet sends `DELETE /v1/pairings/:id`.
4. Machines (`web/src/routes/machines.tsx`): "Pair a machine" shows, and opens the same sheet for a runner. Each runner card gets a menu with "Remove from the hub".
5. When the hub answers 401 `signin_required` to a signed-in device, each screen that reads the hub shows one line in place of its data: "This device was removed from the hub. Pair again." The source list marks the hub source `refused` (`chat/client/threads/sources.ts`), and the shell keeps the runner threads.
6. The sheet and the dialogs use Base UI.

## Why

The owner pairs a new device from one they already hold, and sees each device that can reach the hub (spec section 5.11). The desktop shell spec owns these screens. This issue adds what the sign-in spec asks them to show.

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**The hub keeps no secret it can give back.** It stores a SHA-256 digest of each credential and each pairing code. A list shows metadata only."
- "**A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send."
- "**Only the owner adds access.** A device credential makes a pairing. A runner credential cannot. The first pairing comes from the command line of the host."

Checks:

- The link that Copy link copies holds the code after `#`.
- The sheet shows "Paired: <name>" within 2s of a redeem on another device.
- A removed device shows the line "This device was removed from the hub. Pair again." and keeps its runner threads in the shell.
- No row and no sheet shows a credential. The sheet shows the code only while the pairing is open.
- Each time in the UI has no space between the number and the unit ("2d", "9m").
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. Browser test: "the pairing sheet never shows Paired after a redeem on another device". Score 62: it is the one place where two devices meet, and no unit test covers the poll and the sheet together. Add it only if it still scores 60 or more with issue 05's browser test in place.
2. "a removed device shows the console and fails each read" (a unit test of the source state `refused`)

## Files

New: `web/src/components/access/devices-group.tsx`, `web/src/components/access/pairing-sheet.tsx`, `web/src/api/access.ts`. Changed: `web/src/routes/settings.tsx`, `web/src/routes/machines.tsx`, `web/src/components/workspace/parts.tsx` (`PairHubLine` and `PairHub`), `chat/client/threads/sources.ts`, `package.json` (the QR library of issue 02, if it runs in the browser).

The thread screens build and the desktop shell build may change `settings.tsx` and `machines.tsx` at the same time. Merge the base before review.

## Dependencies

Issue 07 (the paths). Issue 02 (the choice of a QR library). Issue 05 (the sign-in page that a pairing link opens).
