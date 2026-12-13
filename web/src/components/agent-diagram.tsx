import {
  diagramFont,
  layoutDiagram,
  type DiagramEdge,
  type DiagramLayout,
  type PlacedNode,
} from "@platform/diagram/layout"
import {
  traceSteps,
  type TraceRun,
  type TraceStep,
} from "@platform/diagram/trace"
import { useQuery } from "@tanstack/react-query"
import { MinusIcon, PlusIcon } from "lucide-react"
import * as React from "react"
import {
  TransformComponent,
  TransformWrapper,
  useControls,
} from "react-zoom-pan-pinch"

import { recentQuery, runQuery } from "@/api/queries"
import { ago } from "@/api/tickets-view"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type { DiagramNodeId } from "@platform/diagram/types"
import type {
  ApiAgent,
  ApiRun,
  RunDetailResponse,
} from "@platform/http/api-types"

/* ------------------------------------------------------------------
   The figure: the layout of platform/diagram, in the console's tokens.
   The boxes take no pointer or focus styling, and no tab stop.
------------------------------------------------------------------ */

const edgeKey = (e: { from: DiagramNodeId; to: DiagramNodeId }) =>
  `${e.from}-${e.to}`

type Lit = {
  nodes: ReadonlySet<DiagramNodeId>
  edges: ReadonlySet<string>
  /** Rows as "node:index". */
  rows: ReadonlySet<string>
}

const noneLit: Lit = { nodes: new Set(), edges: new Set(), rows: new Set() }

function Node({ node, lit }: { node: PlacedNode; lit: Lit }) {
  const accent = node.kind === "accent"
  const t = node.tagBox
  return (
    <g data-node={node.id} data-lit={lit.nodes.has(node.id) || undefined}>
      <rect
        x={node.x}
        y={node.y}
        width={node.w}
        height={node.h}
        rx={6}
        className="fill-(--dg-paper)"
      />
      <rect
        data-box
        x={node.x}
        y={node.y}
        width={node.w}
        height={node.h}
        rx={6}
        className={
          accent
            ? "fill-(--dg-tint) stroke-(--dg-accent)"
            : "fill-(--dg-node) stroke-(--dg-rule)"
        }
        strokeWidth={accent ? 1.6 : 1}
        strokeDasharray={node.kind === "dashed" ? "4,3" : undefined}
      />
      <rect
        x={t.x}
        y={t.y}
        width={t.w}
        height={t.h}
        rx={2}
        fill="none"
        className="stroke-(--dg-tag)"
        strokeWidth={0.8}
      />
      <text
        x={t.tx}
        y={t.ty}
        fontSize={diagramFont.tag}
        fontWeight={500}
        textAnchor="middle"
        letterSpacing="0.14em"
        className="fill-(--dg-soft) font-mono"
      >
        {node.tag}
      </text>
      {node.nameAt && (
        <text
          x={node.nameAt.x}
          y={node.nameAt.y}
          fontSize={diagramFont.name}
          fontWeight={600}
          className="fill-(--dg-ink) font-sans"
        >
          {node.name}
        </text>
      )}
      {node.rows.map((row, i) => {
        const hit = lit.rows.has(`${node.id}:${i}`)
        const weight = hit ? 600 : undefined
        return (
          <React.Fragment key={i}>
            {row.key !== undefined && (
              <text
                x={row.keyX}
                y={row.y}
                fontSize={diagramFont.row}
                fontWeight={weight}
                className="fill-(--dg-soft) font-mono"
              >
                {row.key}
              </text>
            )}
            <text
              x={row.textX}
              y={row.y}
              fontSize={diagramFont.row}
              fontWeight={weight}
              className="fill-(--dg-ink) font-mono"
            >
              {row.text}
            </text>
            {row.note && (
              <text
                x={row.noteX}
                y={row.y}
                fontSize={diagramFont.row}
                fontWeight={weight}
                textAnchor="end"
                className="fill-(--dg-soft) font-mono"
              >
                {row.note}
              </text>
            )}
          </React.Fragment>
        )
      })}
    </g>
  )
}

function Edge({
  edge,
  ids,
  lit,
  pathRef,
}: {
  edge: DiagramEdge
  ids: { arrow: string; accent: string }
  lit: Lit
  pathRef: (el: SVGPathElement | null) => void
}) {
  return (
    <path
      ref={pathRef}
      data-edge={edgeKey(edge)}
      data-lit={lit.edges.has(edgeKey(edge)) || undefined}
      d={edge.d}
      fill="none"
      className={edge.accent ? "stroke-(--dg-accent)" : "stroke-(--dg-muted)"}
      strokeWidth={edge.accent ? 1.4 : edge.dashed ? 1 : 1.2}
      strokeDasharray={edge.dashed ? "4,3" : undefined}
      markerEnd={
        edge.arrow ? `url(#${edge.accent ? ids.accent : ids.arrow})` : undefined
      }
    />
  )
}

/* ------------------------------------------------------------------
   The entrance: the boxes appear in flow order, then each solid arrow
   draws in with its head on the tip of the line. Once per agent in a
   session. With reduced motion, fades only.
------------------------------------------------------------------ */

const entranceOrder: DiagramNodeId[] = [
  "inputs",
  "reads",
  "agent",
  "sandbox",
  "results",
  "handoff",
  "writes",
]
const entranceDelay = [0, 70, 150, 240, 310, 350, 390]
const easeOut = "cubic-bezier(0.23,1,0.32,1)"
const svgNs = "http://www.w3.org/2000/svg"

const playedKey = "agent-diagram-played"

/** True the first time an agent's diagram shows in this browser session. */
function firstShow(agentId: string): boolean {
  try {
    const played = new Set<string>(
      JSON.parse(sessionStorage.getItem(playedKey) ?? "[]") as string[],
    )
    if (played.has(agentId)) return false
    played.add(agentId)
    sessionStorage.setItem(playedKey, JSON.stringify([...played]))
    return true
  } catch {
    // A blocked storage plays the entrance on each visit.
    return true
  }
}

const reducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches

const delayOf = (id: string) =>
  entranceDelay[entranceOrder.indexOf(id as DiagramNodeId)] ?? 0

function playEntrance(svg: SVGSVGElement, overlay: SVGGElement): () => void {
  const reduce = reducedMotion()
  const animations: Animation[] = []
  const heads: { stop: () => void }[] = []

  for (const node of svg.querySelectorAll<SVGGElement>("[data-node]")) {
    animations.push(
      node.animate(
        reduce
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [
              { opacity: 0, transform: "translateY(4px)" },
              { opacity: 1, transform: "none" },
            ],
        {
          duration: 380,
          delay: delayOf(node.dataset.node ?? ""),
          easing: easeOut,
          fill: "backwards",
        },
      ),
    )
  }

  for (const path of svg.querySelectorAll<SVGPathElement>("path[data-edge]")) {
    const [from = "", to = ""] = (path.dataset.edge ?? "").split("-")
    const delay = Math.max(delayOf(from), delayOf(to))
    if (reduce || path.getAttribute("stroke-dasharray")) {
      animations.push(
        path.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 200,
          delay,
          fill: "backwards",
        }),
      )
      continue
    }
    const length = path.getTotalLength()
    const dash = `${length} ${length}`
    const draw = path.animate(
      [
        { strokeDasharray: dash, strokeDashoffset: length },
        { strokeDasharray: dash, strokeDashoffset: 0 },
      ],
      { duration: 420, delay: delay + 120, easing: easeOut, fill: "backwards" },
    )
    animations.push(draw)
    const marker = path.getAttribute("marker-end")
    if (marker) heads.push(rideHead(svg, overlay, path, marker, draw, length))
  }

  return () => {
    for (const head of heads) head.stop()
    for (const animation of animations) animation.cancel()
  }
}

/**
 * The arrowhead of a drawing line: it rides the tip, turns at each bend and
 * grows from 60%. At the end the real marker of the path takes over.
 */
function rideHead(
  svg: SVGSVGElement,
  overlay: SVGGElement,
  path: SVGPathElement,
  marker: string,
  draw: Animation,
  length: number,
): { stop: () => void } {
  const source = svg.querySelector(`${marker.slice(4, -1)} polygon`)
  const width = Number.parseFloat(getComputedStyle(path).strokeWidth) || 1
  const head = document.createElementNS(svgNs, "polygon")
  head.setAttribute(
    "points",
    [-7, -3, 1, 0, -7, 3].map((n) => n * width).join(" "),
  )
  head.setAttribute("class", source?.getAttribute("class") ?? "")
  head.style.opacity = "0"
  overlay.append(head)
  path.style.markerEnd = "none"

  let frame = 0
  const ride = () => {
    const k = draw.effect?.getComputedTiming().progress
    if (typeof k === "number" && draw.playState !== "finished") {
      const at = Math.max(0.5, k * length)
      const tip = path.getPointAtLength(at)
      const back = path.getPointAtLength(Math.max(0, at - 2))
      const angle = (Math.atan2(tip.y - back.y, tip.x - back.x) * 180) / Math.PI
      const scale = 0.6 + 0.4 * Math.min(1, k / 0.25)
      head.setAttribute(
        "transform",
        `translate(${tip.x} ${tip.y}) rotate(${angle}) scale(${scale})`,
      )
      head.style.opacity = String(Math.min(1, k / 0.15))
    }
    frame = requestAnimationFrame(ride)
  }
  frame = requestAnimationFrame(ride)

  const stop = () => {
    cancelAnimationFrame(frame)
    head.remove()
    path.style.markerEnd = ""
  }
  draw.addEventListener("finish", stop, { once: true })
  draw.addEventListener("cancel", stop, { once: true })
  return { stop }
}

/* ------------------------------------------------------------------
   The trace: a dot follows the path of the last run. The parts that the
   run did not touch drop to half at once. With reduced motion, the same
   steps with no dot.
------------------------------------------------------------------ */

// How long the dot takes on each arrow.
const moveMs: Record<string, number> = {
  "inputs-agent": 480,
  "agent-sandbox": 300,
  "agent-writes": 420,
  "agent-results": 420,
  "results-handoff": 300,
}

const isResultsMove = (step: TraceStep) =>
  step.kind === "move" && step.to === "results"

const easeInOut = (x: number) =>
  x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2

type TraceView = Lit & { tracing: boolean; say: string }

const idle: TraceView = { ...noneLit, tracing: false, say: "" }

function useTrace(
  paths: React.RefObject<Map<string, SVGPathElement>>,
  dot: React.RefObject<SVGCircleElement | null>,
) {
  const [view, setView] = React.useState<TraceView>(idle)
  const token = React.useRef(0)
  React.useEffect(
    () => () => {
      token.current += 1
    },
    [],
  )

  const play = React.useCallback(
    async (steps: TraceStep[]) => {
      const my = ++token.current
      const live = () => my === token.current
      const reduce = reducedMotion()
      const wait = (ms: number) =>
        new Promise<void>((done) => setTimeout(done, ms))
      const update = (change: (v: TraceView) => Partial<TraceView>) => {
        if (live()) setView((v) => ({ ...v, ...change(v) }))
      }
      const add = <T,>(set: ReadonlySet<T>, ...items: T[]) =>
        new Set([...set, ...items])
      const moveDot = (key: string) =>
        new Promise<void>((done) => {
          const path = paths.current.get(key)
          const circle = dot.current
          if (reduce || !path || !circle) {
            setTimeout(done, 180)
            return
          }
          const length = path.getTotalLength()
          const duration = moveMs[key] ?? 300
          const t0 = performance.now()
          circle.style.visibility = "visible"
          const frame = (now: number) => {
            if (!live()) {
              circle.style.visibility = "hidden"
              done()
              return
            }
            const k = Math.min(1, (now - t0) / duration)
            const at = path.getPointAtLength(easeInOut(k) * length)
            circle.setAttribute("cx", String(at.x))
            circle.setAttribute("cy", String(at.y))
            if (k < 1) requestAnimationFrame(frame)
            else {
              circle.style.visibility = "hidden"
              done()
            }
          }
          requestAnimationFrame(frame)
        })

      setView({ ...idle, tracing: true })
      for (const step of steps) {
        if (!live()) return
        switch (step.kind) {
          case "start":
            update((v) => ({
              nodes: add(v.nodes, "inputs"),
              rows: step.row
                ? add(v.rows, `${step.row.node}:${step.row.row}`)
                : v.rows,
              say: step.say,
            }))
            await wait(300)
            break
          case "move": {
            const key = edgeKey(step)
            if (step.to === "results") await wait(250)
            update((v) => ({
              edges: add(v.edges, key),
              ...(step.say !== undefined && { say: step.say }),
            }))
            await moveDot(key)
            update((v) => ({ nodes: add(v.nodes, step.to) }))
            break
          }
          case "light":
            update((v) => ({
              nodes: add(v.nodes, step.from),
              edges: add(v.edges, edgeKey(step)),
              say: step.say,
            }))
            break
          case "rows":
            if (step.say !== undefined) update(() => ({ say: step.say ?? "" }))
            for (const row of step.rows) {
              update((v) => ({ rows: add(v.rows, `${row.node}:${row.row}`) }))
              await wait(140)
              if (!live()) return
            }
            break
          case "approval":
            update(() => ({ say: step.say }))
            await wait(900)
            if (step.answer !== null) update(() => ({ say: step.answer ?? "" }))
            break
          case "end":
            // With no results box, the end keeps the time of the move to
            // it, so the step before stays readable.
            if (!steps.some(isResultsMove)) {
              await wait(250 + (moveMs["agent-results"] ?? 420))
              if (!live()) return
            }
            update((v) => ({
              rows: step.row
                ? add(v.rows, `${step.row.node}:${step.row.row}`)
                : v.rows,
              say: step.say,
            }))
            break
        }
      }
      await wait(1800)
      if (live()) setView(idle)
    },
    [paths, dot],
  )
  return { view, play }
}

/* ------------------------------------------------------------------
   The last run, in the terms of the trace.
------------------------------------------------------------------ */

type EndedRun = ApiRun & { state: TraceRun["state"] }

const isEnded = (run: ApiRun): run is EndedRun =>
  run.state === "succeeded" ||
  run.state === "failed" ||
  run.state === "cancelled"

const endedWord: Record<TraceRun["state"], string> = {
  succeeded: "passed",
  failed: "failed",
  cancelled: "cancelled",
}

function traceRunOf(detail: RunDetailResponse & { run: EndedRun }): TraceRun {
  const { run } = detail
  return {
    trigger: run.trigger.kind,
    repository: run.workspace?.repository ?? null,
    tools: detail.steps.flatMap((step) =>
      step.kind === "tool" && step.toolName !== null
        ? [{ name: step.toolName, done: step.status === "done" }]
        : [],
    ),
    sandbox: run.workspace !== null,
    network: run.workspace?.network ?? null,
    model: run.model,
    state: run.state,
    label: run.label,
    handoff: run.handoff !== null,
  }
}

/* ------------------------------------------------------------------
   The tab.
------------------------------------------------------------------ */

/** A card that holds the header line and the figure. Sized to its content. */
const card =
  "inline-block max-w-full rounded-xl border bg-card px-4 py-3.5 align-top"
const header = "mb-3 flex min-h-7 flex-wrap items-center gap-2.5 text-ui"

function LastRunChip({ run }: { run: EndedRun | null }) {
  const nowMs = useMinute()
  return (
    <span
      data-slot="diagram-last-run"
      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground"
    >
      {run === null ? (
        "No run yet"
      ) : (
        <>
          Last run{" "}
          <b className="font-medium text-foreground">
            {(run.state === "succeeded" ? run.label : null) ??
              endedWord[run.state]}
          </b>{" "}
          · {ago(run.endedAt ?? run.createdAt, nowMs)}
        </>
      )}
    </span>
  )
}

export function AgentDiagram({ entry }: { entry: ApiAgent }) {
  const layout = React.useMemo(
    () => layoutDiagram(entry.diagram),
    [entry.diagram],
  )
  const recent = useQuery(recentQuery(entry.id))
  const last = recent.data?.runs.find(isEnded) ?? null
  const detail = useQuery({
    ...runQuery(last?.id ?? ""),
    enabled: last !== null,
  })

  const frameRef = React.useRef<HTMLDivElement>(null)
  const fits = useFits(frameRef, layout.width)
  const measured = fits !== null

  const svgRef = React.useRef<SVGSVGElement>(null)
  const overlayRef = React.useRef<SVGGElement>(null)
  const dotRef = React.useRef<SVGCircleElement>(null)
  const paths = React.useRef(new Map<string, SVGPathElement>())
  const { view, play } = useTrace(paths, dotRef)

  React.useLayoutEffect(() => {
    const svg = svgRef.current
    const overlay = overlayRef.current
    // Wait for the measure, so the entrance plays on the figure that stays.
    if (!measured || !svg || !overlay || !firstShow(entry.id)) return
    return playEntrance(svg, overlay)
  }, [entry.id, measured])

  const figure = {
    layout,
    lit: view,
    tracing: view.tracing,
    svgRef,
    overlayRef,
    dotRef,
    paths,
  }

  const detailRun = detail.data?.run
  const ready =
    detail.data !== undefined &&
    detailRun !== undefined &&
    isEnded(detailRun) &&
    detailRun.id === last?.id
  const onTrace = () => {
    if (!ready || !detail.data || !detailRun || !isEnded(detailRun)) return
    void play(
      traceSteps(entry.diagram, traceRunOf({ ...detail.data, run: detailRun })),
    )
  }

  return (
    <div
      data-slot="agent-diagram-card"
      className={cn(card, fits === false && "block")}
    >
      <div className={header}>
        {recent.isPending ? (
          <Pill className="h-[22px] w-44 rounded-full" />
        ) : (
          <LastRunChip run={last} />
        )}
        <Button variant="outline" size="sm" disabled={!ready} onClick={onTrace}>
          Trace run
        </Button>
        {fits !== false && (
          <span
            aria-live="polite"
            className="ml-auto text-xs text-muted-foreground"
          >
            {view.say}
          </span>
        )}
      </div>
      <div ref={frameRef}>
        {fits === false ? (
          <Canvas layout={layout} say={view.say}>
            <Figure natural {...figure} />
          </Canvas>
        ) : (
          <Figure {...figure} />
        )}
      </div>
    </div>
  )
}

/**
 * Whether the figure fits its card at full size. Null until the first
 * measure. A figure that does not fit goes on a canvas that pans and zooms.
 */
function useFits(
  frame: React.RefObject<HTMLDivElement | null>,
  width: number,
): boolean | null {
  const [fits, setFits] = React.useState<boolean | null>(null)
  React.useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    const measure = () =>
      setFits(el.getBoundingClientRect().width >= width - 0.5)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [frame, width])
  return fits
}

/* ------------------------------------------------------------------
   The canvas: on a narrow card, the same figure in a box that pans and
   pinch-zooms. It opens at Fit, in the center. The box is as tall as the
   fitted figure, so a small agent leaves no empty band. The wheel scrolls
   the page.
------------------------------------------------------------------ */

type SetTransform = (x: number, y: number, scale: number, ms?: number) => void

const fitPad = 12
// The band under the figure that the zoom bar sits in.
const barBand = 44
const minBoxHeight = 160
const maxBoxHeight = 360
const zoomStep = 0.3
const motionMs = (ms: number) => (reducedMotion() ? 0 : ms)

/** Makes the box as tall as the figure fitted to its width, in bounds. */
function sizeBox(box: HTMLElement | null, layout: DiagramLayout) {
  if (!box) return
  const fitted = (layout.height * (box.clientWidth - 2 * fitPad)) / layout.width
  const height = Math.round(fitted + fitPad + barBand)
  box.style.height = `${Math.min(maxBoxHeight, Math.max(minBoxHeight, height))}px`
}

/** Scales the figure to the box less its pad and the bar, and centers it. */
function fitView(
  box: HTMLElement | null,
  layout: DiagramLayout,
  set: SetTransform,
  ms: number,
) {
  if (!box) return
  const w = box.clientWidth - 2 * fitPad
  const h = box.clientHeight - fitPad - barBand
  const scale = Math.min(w / layout.width, h / layout.height)
  set(
    fitPad + (w - layout.width * scale) / 2,
    fitPad + (h - layout.height * scale) / 2,
    scale,
    ms,
  )
}

function Canvas({
  layout,
  say,
  children,
}: {
  layout: DiagramLayout
  /** The words of the trace. They sit in the band of the zoom bar, so a
   * trace that starts moves nothing on a narrow card. */
  say: string
  children: React.ReactNode
}) {
  const box = React.useRef<HTMLDivElement>(null)
  // Before the first fit, which the library runs in a passive effect.
  React.useLayoutEffect(() => sizeBox(box.current, layout), [layout])
  return (
    <div
      ref={box}
      data-slot="agent-diagram-canvas"
      className="relative overflow-hidden rounded-lg bg-(--dg-paper)"
    >
      <TransformWrapper
        minScale={0.2}
        maxScale={2}
        limitToBounds={false}
        wheel={{ disabled: true }}
        doubleClick={{ step: 0.5 }}
        onInit={(ref) => fitView(box.current, layout, ref.setTransform, 0)}
      >
        <TransformComponent wrapperClass="size-full! cursor-grab active:cursor-grabbing">
          {children}
        </TransformComponent>
        <span
          aria-live="polite"
          className="pointer-events-none absolute right-30 bottom-2 left-3 h-8.5 truncate text-xs leading-8.5 text-muted-foreground"
        >
          {say}
        </span>
        <ZoomBar box={box} layout={layout} />
      </TransformWrapper>
    </div>
  )
}

function ZoomBar({
  box,
  layout,
}: {
  box: React.RefObject<HTMLDivElement | null>
  layout: DiagramLayout
}) {
  const { zoomIn, zoomOut, setTransform } = useControls()

  // A new width (a turned phone) fits the figure again.
  React.useEffect(() => {
    const el = box.current
    if (!el) return
    let width = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      sizeBox(el, layout)
      fitView(el, layout, setTransform, 0)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [box, layout, setTransform])

  return (
    <div className="absolute right-2 bottom-2 flex items-center gap-0.5 rounded-lg border bg-card p-0.5 shadow-xs">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom out"
        onClick={() => zoomOut(zoomStep, motionMs(200))}
      >
        <MinusIcon />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() =>
          fitView(box.current, layout, setTransform, motionMs(250))
        }
      >
        Fit
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Zoom in"
        onClick={() => zoomIn(zoomStep, motionMs(200))}
      >
        <PlusIcon />
      </Button>
    </div>
  )
}

function Figure({
  natural = false,
  layout,
  lit,
  tracing,
  svgRef,
  overlayRef,
  dotRef,
  paths,
}: {
  /** At its own size, for the canvas, not shrunk to the card. */
  natural?: boolean
  layout: DiagramLayout
  lit: Lit
  tracing: boolean
  svgRef: React.Ref<SVGSVGElement>
  overlayRef: React.Ref<SVGGElement>
  dotRef: React.Ref<SVGCircleElement>
  paths: React.RefObject<Map<string, SVGPathElement>>
}) {
  const uid = React.useId().replaceAll(/[^a-zA-Z0-9_-]/g, "")
  const ids = { arrow: `${uid}-arrow`, accent: `${uid}-arrow-accent` }
  const titleId = `${uid}-title`
  const descId = `${uid}-desc`
  return (
    <svg
      ref={svgRef}
      data-slot="agent-diagram"
      data-tracing={tracing || undefined}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      style={{ "--dg-w": `${layout.width}px` } as React.CSSProperties}
      className={cn("block h-auto w-(--dg-w)", !natural && "max-w-full")}
      role="img"
      aria-labelledby={`${titleId} ${descId}`}
    >
      <title id={titleId}>{`${layout.id} agent`}</title>
      <desc id={descId}>
        {`Shows what starts the ${layout.id} agent, what it reads and writes, where it runs and the results it returns.`}
      </desc>
      <defs>
        <marker
          id={ids.arrow}
          markerWidth={8}
          markerHeight={6}
          refX={7}
          refY={3}
          orient="auto"
        >
          <polygon points="0 0, 8 3, 0 6" className="fill-(--dg-muted)" />
        </marker>
        <marker
          id={ids.accent}
          markerWidth={8}
          markerHeight={6}
          refX={7}
          refY={3}
          orient="auto"
        >
          <polygon points="0 0, 8 3, 0 6" className="fill-(--dg-accent)" />
        </marker>
      </defs>
      <rect width="100%" height="100%" rx={8} className="fill-(--dg-paper)" />
      {layout.edges.map((edge) => (
        <Edge
          key={edgeKey(edge)}
          edge={edge}
          ids={ids}
          lit={lit}
          pathRef={(el) => {
            if (el) paths.current.set(edgeKey(edge), el)
            else paths.current.delete(edgeKey(edge))
          }}
        />
      ))}
      <g ref={overlayRef} />
      {layout.nodes.map((node) => (
        <Node key={node.id} node={node} lit={lit} />
      ))}
      <circle ref={dotRef} r={3.5} className="invisible fill-(--dg-accent)" />
    </svg>
  )
}

/* ------------------------------------------------------------------
   The skeleton: the card, its header line and three columns of boxes, in
   the shape of a diagram, before the agent is known.
------------------------------------------------------------------ */

// A skeleton in the shape of a pill or a button. Skeleton owns its radius,
// so a clip gives the rounder shape.
function Pill({ className }: { className: string }) {
  return (
    <div className={cn("overflow-hidden", className)}>
      <Skeleton className="size-full" />
    </div>
  )
}

export function DiagramSkeleton() {
  return (
    <div className={card} aria-hidden>
      <div className={header}>
        <Pill className="h-[22px] w-44 rounded-full" />
        <Pill className="h-7 w-[78px] rounded-lg" />
      </div>
      <div className="flex gap-11 rounded-lg bg-(--dg-paper) p-6">
        <div className="grid content-start gap-8">
          <Skeleton className="h-[72px] w-56" />
          <Skeleton className="h-[88px] w-56" />
        </div>
        <div className="grid content-start gap-10">
          <Skeleton className="h-[108px] w-64" />
          <Skeleton className="h-[104px] w-64" />
        </div>
        <div className="grid content-start gap-8">
          <Skeleton className="h-[88px] w-60" />
          <Skeleton className="h-[56px] w-60" />
        </div>
      </div>
    </div>
  )
}
