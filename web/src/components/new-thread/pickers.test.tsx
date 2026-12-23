import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { EffortPicker, ModelPicker } from "./pickers"
import { AUTO } from "@/lib/thread-defaults"

import type { StartAgent } from "@/api/new-thread-view"

// The pickers read only these fields of the agent.
const agent = {
  models: ["claude-haiku-5-5", "claude-opus-5-5"],
  efforts: ["low", "medium", "high"],
  modelPick: true,
} as unknown as StartAgent

/** The name and the shown text of the one button of the markup. */
function button(html: string) {
  const match = /<button[^>]*aria-label="([^"]*)"[^>]*>(.*?)<\/button>/.exec(
    html,
  )
  return {
    name: match?.[1] ?? "",
    text: (match?.[2] ?? "").replace(/<[^>]*>/g, "").trim(),
  }
}

// The bug: the model and effort pickers had the names "Model" and
// "Effort", so a screen reader never said the picked "Opus 5.5" or "High",
// and voice control could not reach a picker by the text that it shows
// (WCAG 2.5.3, Label in Name).
test("a screen reader hears the model and the effort that the pickers show", () => {
  const shown = [
    renderToStaticMarkup(
      <ModelPicker
        agent={agent}
        value="claude-opus-5-5"
        routed={null}
        routing={false}
        onChange={() => {}}
      />,
    ),
    // Auto, once the router picked a model.
    renderToStaticMarkup(
      <ModelPicker
        agent={agent}
        value={AUTO}
        routed={{
          id: "p1",
          model: "claude-haiku-5-5",
          effort: "low",
          reason: "A short task",
          fallback: false,
        }}
        routing={false}
        onChange={() => {}}
      />,
    ),
    renderToStaticMarkup(
      <EffortPicker
        agent={agent}
        value="high"
        auto={false}
        routed={null}
        onChange={() => {}}
      />,
    ),
  ].map(button)
  expect(shown.map((b) => b.text)).toEqual(["Opus 5.5", "Haiku 5.5", "High"])
  for (const { name, text } of shown) expect(name).toContain(text)
})
