# Decode the HTML escapes of a command description

Status: fixed. `shortened` in `runner/drivers/claude/commands.ts` decodes the HTML escapes with `decodeHTML` of the `entities` package (9.0.0, already in the tree through `parse5`, now a direct dependency), and the menu still shows the text as text. A test checks that `&lt;b&gt; &amp; &quot;keeps&quot;` shows as `<b> & "keeps"`.

Follow-up of [issue 14](14-slash-menu.md) (the slash menu).

Claude Code sends a command description with HTML escapes, so a row shows a literal `&lt;`. Fix: decode the entities in the Claude mapping (`runner/drivers/claude/commands.ts`, `shortened`) to plain text. Never render the text as HTML. A test: a description with `&lt;b&gt;` shows `<b>` as text.
