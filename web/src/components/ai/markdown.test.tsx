import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { MarkdownText } from "./markdown"

function render(text: string, streaming = false) {
  return renderToStaticMarkup(
    <MarkdownText text={text} streaming={streaming} />,
  )
}

describe("MarkdownText", () => {
  // The bug: an agent reply makes the page load a remote file, run a
  // script, or open a link with the referrer of the page.
  test("loads nothing and runs nothing from the text", () => {
    const html = render(
      [
        "![a chart](https://example.com/chart.png)",
        "",
        "[docs](https://example.com/docs) and [run](javascript:alert(1))",
        "[data](data:text/html,x) and [up](../x)",
        "",
        '<img src="https://example.com/x.png" onerror="alert(1)">',
        "",
        '<script>alert(1)</script> <iframe src="https://example.com"></iframe>',
      ].join("\n"),
    )
    expect(html).not.toContain("<img")
    expect(html).not.toContain("<script")
    expect(html).not.toContain("<iframe")
    expect(html).not.toContain("javascript:")
    expect(html).toContain("Image: a chart")
    expect(html).toContain(
      '<a href="https://example.com/docs" target="_blank" rel="noreferrer">docs</a>',
    )
    expect(html).not.toContain("data:")
    expect(html).toContain('<a href="../x"')
    // Raw HTML stays text.
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
  })

  // The bug: each block of a streaming reply shows its own caret, as
  // streamdown runs the rehype plugins once for each block.
  test("a streaming reply has one caret, at the end of its last block", () => {
    const html = render("# Plan\n\nFirst **step\n\n- one\n- tw", true)
    expect(html.match(/data-slot="caret"/g)).toHaveLength(1)
    expect(html).toMatch(/<li>tw<span class="caret" data-slot="caret">/)
    expect(render("Done.\n\n- one")).not.toContain("caret")
  })
})
