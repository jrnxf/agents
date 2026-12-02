import { definePlaceholder } from "@jrnxf/agents/define"

export default definePlaceholder({
  id: "event-watcher",
  description: "Reads an event from a webhook and acts on it.",
  order: 2,
})
