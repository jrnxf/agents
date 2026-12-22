// The page layer (notes spec 5.5 and 7.4, issue 07). It runs in the frame
// of an agent page, the one script there with the nonce of the page. The
// frame has an opaque origin, so the layer reaches the app only by
// postMessage, and the app checks each message (page-messages.ts).
//
// The layer reports a pick: a text selection, or an element with the Pick
// switch of the app on (Shift adds more elements to the pick). It never
// asks the app to send a message: a pick only adds a note to the tray.
//
// Messages to the app, each with `source: "agents-page-layer"`:
//   { type: "ready" }   once, as the frame loads
//   { type: "pick", pick: { kind: "text", selector, tag, quote, prefix,
//     suffix, rect } }
//   { type: "pick", pick: { kind: "element", selector, tag, label, more,
//     rect } }
//   { type: "clear" }   the pick is gone
// Messages from the app, each with `source: "agents-app"`:
//   { type: "pick-mode", on }   turns element pick on or off
//   { type: "reset" }           drops the pick, as a note took it
//
// A classic script: its top-level names live in the script scope of the
// frame, and no other script runs there (page-document.ts).
"use strict"

const SOURCE = "agents-page-layer"
// The caps of the pick, as in NOTE_LIMITS and page-messages.ts of the app.
// The app drops a message over a cap, so the layer cuts to the caps first.
const QUOTE = 500
const CONTEXT = 32
const LABEL = 120
const MORE = 50
const SELECTOR = 1000
// A data-* value longer than this is likely made at random, not a name.
const DATA_VALUE = 80

const post = (message) =>
  parent.postMessage({ source: SOURCE, ...message }, "*")

post({ type: "ready" })

let picking = false
/** The picked elements of an element pick, the first one first. */
let picked = []
/** The last pick sent, sent again when the page scrolls. */
let current = null

const unique = (selector) => {
  try {
    return document.querySelectorAll(selector).length === 1
  } catch {
    return false
  }
}

const tagOf = (element) => element.localName.toLowerCase()

/**
 * A CSS selector of one element: its id or a stable data-* attribute
 * first, then a path of tags from the nearest ancestor with an id, or
 * from the body.
 */
const selectorOf = (element) => {
  if (element.id !== "") {
    const selector = `#${CSS.escape(element.id)}`
    if (unique(selector)) return selector
  }
  for (const { name, value } of element.attributes) {
    if (!name.startsWith("data-") || value === "") continue
    if (value.length > DATA_VALUE) continue
    const selector = `${tagOf(element)}[${name}="${CSS.escape(value)}"]`
    if (unique(selector)) return selector
  }
  const parts = []
  let node = element
  while (node !== null && node !== document.body) {
    if (node !== element && node.id !== "") {
      const id = `#${CSS.escape(node.id)}`
      if (unique(id)) {
        parts.unshift(id)
        return parts.join(" > ")
      }
    }
    const parentNode = node.parentElement
    if (parentNode === null) break
    const same = [...parentNode.children].filter(
      (child) => child.localName === node.localName,
    )
    parts.unshift(
      same.length === 1
        ? tagOf(node)
        : `${tagOf(node)}:nth-of-type(${same.indexOf(node) + 1})`,
    )
    node = parentNode
  }
  parts.unshift("body")
  return parts.join(" > ")
}

const rectOf = (box) => ({
  x: box.left,
  y: box.top,
  width: box.width,
  height: box.height,
})

const send = (pick) => {
  current = pick
  if (pick === null) post({ type: "clear" })
  else post({ type: "pick", pick: pick() })
}

// The outline of the element under the pointer, and of each picked one.
// The boxes hang on the root element, not the body, so a path selector
// from the body never counts them.
const box = (color) => {
  const element = document.createElement("div")
  element.setAttribute("aria-hidden", "true")
  element.style.cssText = `position:fixed;pointer-events:none;z-index:2147483647;box-sizing:border-box;border:2px solid ${color};border-radius:2px;display:none`
  document.documentElement.append(element)
  return element
}
const place = (element, target) => {
  if (target === null) {
    element.style.display = "none"
    return
  }
  const rect = target.getBoundingClientRect()
  element.style.display = "block"
  element.style.left = `${rect.left}px`
  element.style.top = `${rect.top}px`
  element.style.width = `${rect.width}px`
  element.style.height = `${rect.height}px`
}
let hover = null
let hovered = null
let pickedBoxes = []
const drawPicked = () => {
  for (const element of pickedBoxes) element.remove()
  pickedBoxes = picked.map((target) => {
    const element = box("#2563eb")
    place(element, target)
    return element
  })
}

const elementPick = () => {
  const [first, ...rest] = picked
  const label = (first.textContent ?? "").replace(/\s+/g, " ").trim()
  const more = rest.map(selectorOf).filter((s) => s.length <= SELECTOR)
  return {
    kind: "element",
    selector: selectorOf(first),
    tag: tagOf(first),
    label: label.slice(0, LABEL),
    ...(more.length > 0 ? { more } : {}),
    rect: rectOf(first.getBoundingClientRect()),
  }
}

const textPick = (range) => () => {
  // A triple click ends the range at the start of the next block, so the
  // element of the pick is the smallest one around the start of the range
  // that holds the whole quote.
  const quote = range.toString().trim()
  const start = range.startContainer
  let target =
    (start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement) ??
    document.body
  while (
    target !== document.body &&
    target.parentElement !== null &&
    !(target.textContent ?? "").includes(quote)
  ) {
    target = target.parentElement
  }
  const text = target.textContent ?? ""
  let lead = 0
  if (target.contains(start)) {
    const before = document.createRange()
    before.selectNodeContents(target)
    before.setEnd(start, range.startOffset)
    lead = before.toString().length
  }
  const found = text.indexOf(quote, lead)
  const at = found === -1 ? Math.max(text.indexOf(quote), 0) : found
  const kept = quote.slice(0, QUOTE)
  // The rect of the last line with text: a triple click adds an empty one.
  const rects = [...range.getClientRects()].filter((rect) => rect.width > 0)
  const last = rects.at(-1) ?? range.getBoundingClientRect()
  return {
    kind: "text",
    selector: selectorOf(target),
    tag: tagOf(target),
    quote: kept,
    prefix: text.slice(Math.max(at - CONTEXT, 0), at),
    suffix: text.slice(at + kept.length, at + kept.length + CONTEXT),
    rect: rectOf(last),
  }
}

const reportSelection = () => {
  if (picking) return
  const selection = document.getSelection()
  if (
    selection === null ||
    selection.isCollapsed ||
    selection.rangeCount === 0 ||
    selection.toString().trim() === ""
  ) {
    if (current !== null) send(null)
    return
  }
  send(textPick(selection.getRangeAt(0)))
}

const clearPick = () => {
  picked = []
  drawPicked()
  document.getSelection()?.removeAllRanges()
  if (current !== null) send(null)
}

const setPicking = (on) => {
  if (on === picking) return
  clearPick()
  picking = on
  if (on) {
    hover = box("#60a5fa")
    document.documentElement.style.cursor = "crosshair"
  } else {
    hover?.remove()
    hover = null
    hovered = null
    document.documentElement.style.cursor = ""
  }
}

// A pointer down and up ends a mouse selection. A key ends a keyboard
// one. A selection change with no button down covers the rest.
let pointerDown = false
document.addEventListener("pointerdown", () => {
  pointerDown = true
})
document.addEventListener("pointerup", () => {
  pointerDown = false
  setTimeout(reportSelection)
})
document.addEventListener("selectionchange", () => {
  if (!pointerDown) reportSelection()
})

// In pick mode a press picks an element and does nothing else: no link
// opens, no form sends, no text is selected.
const block = (event) => {
  if (!picking) return
  event.preventDefault()
  event.stopPropagation()
}
for (const type of ["pointerdown", "mousedown", "mouseup", "dblclick"]) {
  document.addEventListener(type, block, true)
}
document.addEventListener(
  "pointermove",
  (event) => {
    if (!picking || hover === null) return
    const target = event.target instanceof Element ? event.target : null
    hovered = target === document.documentElement ? null : target
    place(hover, hovered)
  },
  true,
)
document.addEventListener(
  "click",
  (event) => {
    if (!picking) return
    block(event)
    const target = event.target
    if (!(target instanceof Element)) return
    if (target === document.documentElement) return
    if (event.shiftKey && picked.length > 0) {
      const at = picked.indexOf(target)
      if (at > 0) picked.splice(at, 1)
      else if (at === -1 && picked.length <= MORE) picked.push(target)
    } else {
      picked = [target]
    }
    drawPicked()
    send(elementPick)
  },
  true,
)
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") clearPick()
})

// The rect of a pick moves with the page: send the pick again, once a
// frame at most.
let queued = false
const follow = () => {
  if (queued) return
  queued = true
  requestAnimationFrame(() => {
    queued = false
    if (picking) drawPicked()
    if (hover !== null) place(hover, hovered)
    if (current !== null) send(current)
  })
}
addEventListener("scroll", follow, true)
addEventListener("resize", follow)

addEventListener("message", (event) => {
  // Only the app that holds the frame may steer the layer.
  if (event.source !== parent) return
  const data = event.data
  if (typeof data !== "object" || data === null) return
  if (data.source !== "agents-app") return
  if (data.type === "pick-mode") setPicking(data.on === true)
  if (data.type === "reset") clearPick()
})
