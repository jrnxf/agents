# Decode the HTML escapes of a command description

Status: not built.

Follow-up of [issue 14](14-slash-menu.md) (the slash menu).

Claude Code sends a command description with HTML escapes, so a row shows a literal `&lt;`. Fix: decode the entities in the Claude mapping (`runner/drivers/claude/commands.ts`, `shortened`) to plain text. Never render the text as HTML. A test: a description with `&lt;b&gt;` shows `<b>` as text.
