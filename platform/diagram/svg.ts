// A static SVG of an agent diagram, for a README. The style is the mono-print
// skin of the diagram-design skill: black and grey ink, system fonts,
// orthogonal arrows and one accent box. The console draws the same layout
// with its own colour tokens instead.

import { diagramFont, layoutDiagram, type PlacedNode } from "./layout"

import type { DiagramModel } from "./types"

export const diagramSkins = {
  light: {
    paper: "#f7f7f4",
    ink: "#2b2b2b",
    muted: "#4a4a4a",
    soft: "#5c5c5c",
    rule: "rgba(43,43,43,0.30)",
    accent: "#111111",
    accentTint: "rgba(17,17,17,0.06)",
    tag: "rgba(43,43,43,0.40)",
    nodeFill: "#ffffff",
  },
  dark: {
    paper: "#1c1c1c",
    ink: "#f2f2f0",
    muted: "#c8c8c8",
    soft: "#9a9a9a",
    rule: "rgba(242,242,240,0.30)",
    accent: "#f0f0f0",
    accentTint: "rgba(240,240,240,0.08)",
    tag: "rgba(242,242,240,0.40)",
    nodeFill: "#232323",
  },
}
type Skin = (typeof diagramSkins)["light"]

const sans = "'Geist', system-ui, -apple-system, 'Segoe UI', sans-serif"
const mono = "'Geist Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace"

function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

function drawNode(n: PlacedNode, s: Skin): string {
  const row = diagramFont.row
  const stroke = n.kind === "accent" ? s.accent : s.rule
  const fill = n.kind === "accent" ? s.accentTint : s.nodeFill
  const width = n.kind === "accent" ? 1.6 : 1
  const dash = n.kind === "dashed" ? ` stroke-dasharray="4,3"` : ""
  const t = n.tagBox
  const out = [
    `  <g id="node-${n.id}">`,
    `    <rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="6" fill="${s.paper}"/>`,
    `    <rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="${width}"${dash}/>`,
    `    <rect x="${t.x}" y="${t.y}" width="${t.w}" height="${t.h}" rx="2" fill="none" stroke="${s.tag}" stroke-width="0.8"/>`,
    `    <text x="${t.tx}" y="${t.ty}" fill="${s.soft}" font-size="${diagramFont.tag}" font-weight="500" font-family="${mono}" text-anchor="middle" letter-spacing="0.14em">${esc(n.tag)}</text>`,
  ]
  if (n.nameAt && n.name) {
    out.push(
      `    <text x="${n.nameAt.x}" y="${n.nameAt.y}" fill="${s.ink}" font-size="${diagramFont.name}" font-weight="600" font-family="${sans}">${esc(n.name)}</text>`,
    )
  }
  for (const r of n.rows) {
    if (r.key !== undefined) {
      out.push(
        `    <text x="${r.keyX}" y="${r.y}" fill="${s.soft}" font-size="${row}" font-family="${mono}">${esc(r.key)}</text>`,
      )
    }
    out.push(
      `    <text x="${r.textX}" y="${r.y}" fill="${s.ink}" font-size="${row}" font-family="${mono}">${esc(r.text)}</text>`,
    )
    if (r.note) {
      out.push(
        `    <text x="${r.noteX}" y="${r.y}" fill="${s.soft}" font-size="${row}" font-family="${mono}" text-anchor="end">${esc(r.note)}</text>`,
      )
    }
  }
  out.push("  </g>")
  return out.join("\n")
}

const marker = (id: string, fill: string) =>
  `    <marker id="${id}" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill="${fill}"/></marker>`

/** The README SVG of a diagram, in the light or the dark skin. */
export function diagramSvg(
  model: DiagramModel,
  theme: "light" | "dark",
): string {
  const s = diagramSkins[theme]
  const { width, height, nodes, edges } = layoutDiagram(model)
  const slug = `${model.id}${theme === "dark" ? "-dark" : ""}`
  const desc =
    model.kind === "placeholder"
      ? `${model.id} is a placeholder with no triggers, tools or results yet.`
      : `Shows what starts the ${model.id} agent, what it reads and writes, where it runs and the results it returns.`
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="${slug}-title ${slug}-desc">`,
    `  <title id="${slug}-title">${esc(model.id)} agent</title>`,
    `  <desc id="${slug}-desc">${esc(desc)}</desc>`,
    "  <defs>",
    marker(`${slug}-arrow`, s.muted),
    marker(`${slug}-arrow-accent`, s.accent),
    "  </defs>",
    `  <rect width="100%" height="100%" rx="8" fill="${s.paper}"/>`,
    ...edges.map(
      (p) =>
        `  <path d="${p.d}" fill="none" stroke="${p.accent ? s.accent : s.muted}" stroke-width="${p.accent ? 1.4 : p.dashed ? 1 : 1.2}"${p.dashed ? ` stroke-dasharray="4,3"` : ""}${p.arrow ? ` marker-end="url(#${slug}-${p.accent ? "arrow-accent" : "arrow"})"` : ""}/>`,
    ),
    ...nodes.map((n) => drawNode(n, s)),
    "</svg>",
    "",
  ].join("\n")
}
