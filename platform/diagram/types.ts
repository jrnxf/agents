// Plain types and constants only. The web app imports the layout and the
// trace, which use these, so nothing here may pull in server code.

/** The note of a write that the owner approves first. */
export const askNote = "owner approves"

/** The boxes of a diagram, in flow order. */
export const diagramNodeIds = [
  "inputs",
  "reads",
  "agent",
  "sandbox",
  "results",
  "handoff",
  "writes",
] as const
export type DiagramNodeId = (typeof diagramNodeIds)[number]

/**
 * One row of a box. `ref` names what the row stands for, so a trace can find
 * it: a trigger kind, a tool name, a result label, or a sandbox part.
 */
export type DiagramRow = {
  key?: string
  text: string
  note?: string
  ref?: string
}

export type DiagramNode = {
  id: DiagramNodeId
  tag: string
  name?: string
  rows: DiagramRow[]
  /** `accent`: the agent. `dashed`: a placeholder or the handoff button. */
  kind: "plain" | "accent" | "dashed"
}

/**
 * What the diagram of an agent shows, before any layout. The service builds
 * it from the definition (model.ts), and the API sends it as JSON.
 */
export type DiagramModel =
  | { kind: "placeholder"; id: string; node: DiagramNode }
  | {
      kind: "agent"
      id: string
      nodes: Partial<Record<DiagramNodeId, DiagramNode>> & {
        inputs: DiagramNode
        agent: DiagramNode
      }
    }
