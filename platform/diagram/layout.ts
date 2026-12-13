// The layout of an agent diagram: where each box, each line of text and each
// arrow goes. It is pure, so the console and the README script draw the same
// picture from it, each in its own colours.
//
// Column A holds the inputs over the reads. Column B holds the agent over the
// sandbox. Column C holds the results, then the handoff button, then the
// writes. The arrows are orthogonal, with r=8 elbows.

import type {
  DiagramModel,
  DiagramNode,
  DiagramNodeId,
  DiagramRow,
} from "./types"

// Width budget from the diagram-design skill: 0.60em a character for sans,
// 0.62em for mono. No font is measured, so the layout is the same everywhere.
const monoW = (s: string, px: number) => s.length * px * 0.62
const sansW = (s: string, px: number) => s.length * px * 0.6
const up4 = (n: number) => Math.ceil(n / 4) * 4

/** The font sizes of a box: its rows, its name and its tag. */
export const diagramFont = { row: 11, name: 14, tag: 7 } as const

const STEP = 17 // row height
const PAD = 12 // inner padding
const GAP_X = 44 // column gap
const GAP_Y = 32 // row gap
const PORT = 28 // port offset from a node's top edge
const MARGIN = 24

/** One line of text in a box, at its baseline. */
export type PlacedRow = DiagramRow & {
  y: number
  keyX: number
  textX: number
  /** The right edge of the note, which is drawn end-anchored. */
  noteX: number
}

export type PlacedNode = Omit<DiagramNode, "rows"> & {
  x: number
  y: number
  w: number
  h: number
  tag: string
  /** The outlined tag at the top left, and the centre of its text. */
  tagBox: { x: number; y: number; w: number; h: number; tx: number; ty: number }
  /** The baseline of the name, when the box has one. */
  nameAt: { x: number; y: number } | null
  rows: PlacedRow[]
}

export type DiagramEdge = {
  from: DiagramNodeId
  to: DiagramNodeId
  /** The SVG path. */
  d: string
  /** The flow of the run: the arrows in and out of the agent's top port. */
  accent: boolean
  dashed: boolean
  arrow: boolean
}

export type DiagramLayout = {
  id: string
  width: number
  height: number
  /** In drawing order: inputs and agent first, as the README draws them. */
  nodes: PlacedNode[]
  edges: DiagramEdge[]
}

function measure(spec: DiagramNode): { w: number; h: number; keyW: number } {
  const row = diagramFont.row
  const keyW = Math.max(
    0,
    ...spec.rows.map((r) => (r.key ? monoW(r.key, row) : 0)),
  )
  const rowW = Math.max(
    0,
    ...spec.rows.map(
      (r) =>
        (r.key ? keyW + 12 : 0) +
        monoW(r.text, row) +
        (r.note ? 16 + monoW(r.note, row) : 0),
    ),
  )
  const nameW = spec.name ? sansW(spec.name, diagramFont.name) : 0
  const tagW = monoW(spec.tag, diagramFont.tag) * 1.18 + 12
  const w = up4(Math.max(rowW, nameW, tagW) + PAD * 2)
  const h = up4(firstBaseline(spec) + (spec.rows.length - 1) * STEP + PAD)
  return { w, h, keyW }
}

const firstBaseline = (spec: DiagramNode) => (spec.name ? 58 : 38)

/** Places a box. Its text follows its width, so set `w` with `widen`. */
function place(spec: DiagramNode, x: number, y: number, w?: number) {
  const m = measure(spec)
  const width = Math.max(m.w, w ?? 0)
  const tagW = up4(monoW(spec.tag, diagramFont.tag) * 1.18 + 12)
  let rowY = y + firstBaseline(spec)
  const rows = spec.rows.map((r) => {
    const placed: PlacedRow = {
      ...r,
      y: rowY,
      keyX: x + PAD,
      textX: x + PAD + (r.key === undefined ? 0 : m.keyW + 12),
      noteX: x + width - PAD,
    }
    rowY += STEP
    return placed
  })
  const node: PlacedNode = {
    ...spec,
    x,
    y,
    w: width,
    h: m.h,
    tagBox: {
      x: x + 8,
      y: y + 8,
      w: tagW,
      h: 12,
      tx: x + 8 + tagW / 2,
      ty: y + 16.5,
    },
    nameAt: spec.name ? { x: x + PAD, y: y + 38 } : null,
    rows,
  }
  return node
}

// A two-bend orthogonal connector with r=8 elbows.
function elbow(x1: number, y1: number, x2: number, y2: number): string {
  if (y1 === y2) return `M ${x1},${y1} H ${x2}`
  const mid = (x1 + x2) / 2
  const d = y2 > y1 ? 8 : -8
  return `M ${x1},${y1} H ${mid - 8} Q ${mid},${y1} ${mid},${y1 + d} V ${y2 - d} Q ${mid},${y2} ${mid + 8},${y2} H ${x2}`
}

const widthOf = (...specs: (DiagramNode | undefined)[]) =>
  Math.max(0, ...specs.filter((x) => x !== undefined).map((x) => measure(x).w))

/** Where each part of the diagram of `model` goes. */
export function layoutDiagram(model: DiagramModel): DiagramLayout {
  const M = MARGIN
  if (model.kind === "placeholder") {
    const n = place(model.node, M, M)
    return {
      id: model.id,
      width: n.x + n.w + M,
      height: n.y + n.h + M,
      nodes: [n],
      edges: [],
    }
  }
  const {
    inputs: inputsSpec,
    reads: readsSpec,
    agent: agentSpec,
    sandbox: sandboxSpec,
    results: resultsSpec,
    handoff: handoffSpec,
    writes: writesSpec,
  } = model.nodes
  const placed: Partial<Record<DiagramNodeId, PlacedNode>> = {}
  const edges: DiagramEdge[] = []
  const edge = (
    from: DiagramNodeId,
    to: DiagramNodeId,
    d: string,
    style: { accent?: boolean; dashed?: boolean; arrow?: boolean },
  ) =>
    edges.push({
      from,
      to,
      d,
      accent: style.accent ?? false,
      dashed: style.dashed ?? false,
      arrow: style.arrow ?? false,
    })

  const xA = M
  const wA = widthOf(inputsSpec, readsSpec)
  const xB = xA + wA + GAP_X
  const wB = widthOf(agentSpec, sandboxSpec)
  const xC = xB + wB + GAP_X
  const wC = Math.max(
    widthOf(resultsSpec, writesSpec),
    handoffSpec ? measure(handoffSpec).w + 24 : 0,
  )

  const top = M
  const inputs = place(inputsSpec, xA, top, wA)
  const agent = place(agentSpec, xB, top, wB)
  placed.inputs = inputs
  placed.agent = agent
  const low = agent.y + agent.h - 20 // lower port on the agent's side edges

  edge(
    "inputs",
    "agent",
    elbow(inputs.x + inputs.w, top + PORT, agent.x, top + PORT),
    { accent: true, arrow: true },
  )

  if (readsSpec) {
    const r = place(
      readsSpec,
      xA,
      Math.max(inputs.y + inputs.h + GAP_Y, low - PORT + 16),
      wA,
    )
    placed.reads = r
    edge("reads", "agent", elbow(r.x + r.w, r.y + PORT, agent.x, low), {
      arrow: true,
    })
  }
  if (sandboxSpec) {
    const sb = place(sandboxSpec, xB, agent.y + agent.h + GAP_Y + 8, wB)
    placed.sandbox = sb
    const cx = agent.x + 40
    edge("agent", "sandbox", `M ${cx},${agent.y + agent.h} V ${sb.y}`, {
      dashed: true,
    })
  }
  let results: PlacedNode | undefined
  if (resultsSpec) {
    results = place(resultsSpec, xC, top, wC)
    placed.results = results
    edge(
      "agent",
      "results",
      elbow(agent.x + agent.w, top + PORT, xC, top + PORT),
      { accent: true, arrow: true },
    )
  }
  let below = results ? results.y + results.h : top
  if (handoffSpec && results) {
    const h = place(handoffSpec, xC + 24, below + GAP_Y, wC - 24)
    placed.handoff = h
    edge("results", "handoff", `M ${xC + 24 + 40},${below} V ${h.y}`, {
      dashed: true,
      arrow: true,
    })
    below = h.y + h.h
  }
  if (writesSpec) {
    const wy = results ? Math.max(below + GAP_Y, low - PORT + 16) : top
    placed.writes = place(writesSpec, xC, wy, wC)
    edge(
      "agent",
      "writes",
      elbow(agent.x + agent.w, results ? low : top + PORT, xC, wy + PORT),
      { arrow: true },
    )
  }
  // The README order: each box after the arrows, inputs and agent first.
  const order: DiagramNodeId[] = [
    "inputs",
    "agent",
    "reads",
    "sandbox",
    "results",
    "handoff",
    "writes",
  ]
  const nodes = order.flatMap((id) => placed[id] ?? [])
  return {
    id: model.id,
    width: Math.max(...nodes.map((n) => n.x + n.w)) + M,
    height: Math.max(...nodes.map((n) => n.y + n.h)) + M,
    nodes,
    edges,
  }
}
