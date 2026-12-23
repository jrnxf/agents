import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { PickSelects } from "./model-pick"

// The bug: the model and effort selects of the start form had the names
// "Model" and "Effort", so a screen reader never said the picked model or
// effort, and voice control could not reach a select by the text that it
// shows (WCAG 2.5.3, Label in Name).
test("a screen reader hears the model and the effort that the selects show", () => {
  const html = renderToStaticMarkup(
    <PickSelects
      models={["claude-haiku-5-5", "claude-opus-5-5"]}
      efforts={["low", "high"]}
      value={{ model: "claude-opus-5-5", effort: "high" }}
      picked={null}
      onChange={() => {}}
    />,
  )
  const shown = Array.from(
    html.matchAll(/<button[^>]*aria-label="([^"]*)"[^>]*>(.*?)<\/button>/g),
    ([, name = "", inner = ""]) => ({
      name,
      text: inner
        .replace(/<[^>]*>/g, "")
        .replace("▼", "")
        .trim(),
    }),
  )
  expect(shown.map((b) => b.text)).toEqual(["Opus 5.5", "high"])
  for (const { name, text } of shown) expect(name).toContain(text)
})
