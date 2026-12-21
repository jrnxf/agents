import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { MarkdownView } from "./markdown-view"

// The bug: the review of a Markdown file shows no mark at a changed block,
// because a plugin before the marks dropped the source lines of the tree.
test("marks the blocks and the table rows that hold an added line", () => {
  const text = [
    "# Title",
    "",
    "Old text.",
    "",
    "New text.",
    "",
    "| a | b |",
    "| - | - |",
    "| 1 | 2 |",
    "| 3 | 4 |",
  ].join("\n")
  const html = renderToStaticMarkup(
    <MarkdownView text={text} added={new Set([5, 10])} />,
  )
  expect(html).toContain("<p>Old text.</p>")
  expect(html).toContain('<p data-changed="true">New text.</p>')
  expect(html).toContain("<tr><td>1</td>")
  expect(html).toContain('<tr data-added="true"><td>3</td>')
})

// A file wraps its lines by hand, and a soft wrap is a space, as GitHub
// shows a file. Only agent text shows a single line break as a break.
test("keeps a soft wrap of a file as a space", () => {
  const html = renderToStaticMarkup(
    <MarkdownView text={"one\ntwo"} added={new Set()} />,
  )
  expect(html).not.toContain("<br")
})
