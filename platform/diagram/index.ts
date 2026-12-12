// The diagram of an agent: what starts it, what it reads and writes, where it
// runs and the results it returns. The console draws it live, and a README
// script writes it as SVG files.

export { diagramModel } from "./model"
export {
  diagramFont,
  layoutDiagram,
  type DiagramEdge,
  type DiagramLayout,
  type PlacedNode,
  type PlacedRow,
} from "./layout"
export { diagramSkins, diagramSvg } from "./svg"
export {
  traceSteps,
  type TraceRow,
  type TraceRun,
  type TraceStep,
} from "./trace"
export {
  diagramNodeIds,
  type DiagramModel,
  type DiagramNode,
  type DiagramNodeId,
  type DiagramRow,
} from "./types"
