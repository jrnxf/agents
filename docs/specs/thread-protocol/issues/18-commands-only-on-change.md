# Send the commands only when the list changes

Status: not built.

Follow-up of [thread screens issue 14](../../thread-screens/issues/14-slash-menu.md) (the slash menu).

Send `commands` only when the list changes. Today the host sends the full state after each log entry (`runner/thread/host.ts:1190`), and the server forwards each state (`runner/server/server.ts:178`). So a list of 167 commands adds about 36 KB per log entry per view. Fix: leave out `commands` when it equals the last list sent, and let a view keep its last list. This gives a lasting meaning to the protocol (a missing field means "no change", not "no commands"), so it goes on the morning list.
