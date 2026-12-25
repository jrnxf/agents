// The face of a run page at rest on the last visit, kept by run, so the
// run skeleton draws that page before its run row loads: the composer or
// none, its placeholder and Skills button, and the heights of the header
// row and the composer. A long title wraps the header to two lines on a
// phone, and the model menu of the run can wrap the composer foot.

import * as React from "react"

import { recall, remember } from "@/lib/remember"

const RUN_FACES = "run-faces"

/** The runs whose face the browser keeps. An older one gets the default. */
const KEPT_RUNS = 50

/** The height of a part at a width. */
export type KeptBox = { width: number; height: number }

export type KeptRunFace = {
  composer: boolean
  placeholder: string
  skills: boolean
  /** The top row of the header. */
  header: KeptBox | null
  /** The composer with an empty field. */
  box: KeptBox | null
}

/** The key of the thread page of a chat: it shows the tip of the chat. */
export function threadFaceKey(chain: string): string {
  return `thread:${chain}`
}

function isBox(value: unknown): value is KeptBox | null {
  if (value === null) return true
  if (typeof value !== "object") return false
  const box = value as Partial<KeptBox>
  return typeof box.width === "number" && typeof box.height === "number"
}

function isFace(value: unknown): value is KeptRunFace {
  if (typeof value !== "object" || value === null) return false
  const face = value as Partial<KeptRunFace>
  return (
    typeof face.composer === "boolean" &&
    typeof face.placeholder === "string" &&
    typeof face.skills === "boolean" &&
    isBox(face.header) &&
    isBox(face.box)
  )
}

function keptFaces(): Record<string, unknown> {
  const faces = recall<unknown>(RUN_FACES)
  return typeof faces === "object" && faces !== null
    ? (faces as Record<string, unknown>)
    : {}
}

/** The face of the page of `key` on the last visit, or null with none. */
export function keptRunFace(key: string | undefined): KeptRunFace | null {
  if (key === undefined) return null
  const face = keptFaces()[key]
  return isFace(face) ? face : null
}

/** Keeps the face of the pages of `keys`, as the newest of the kept runs. */
function keepRunFace(keys: readonly string[], face: KeptRunFace) {
  const faces = keptFaces()
  const text = JSON.stringify(face)
  if (keys.every((key) => JSON.stringify(faces[key]) === text)) return
  const others = Object.entries(faces).filter(([key]) => !keys.includes(key))
  remember(
    RUN_FACES,
    Object.fromEntries(
      [...others, ...keys.map((key) => [key, face] as const)].slice(-KEPT_RUNS),
    ),
  )
}

/** What a run skeleton draws of the composer. */
export type DrawnFace = Pick<KeptRunFace, "composer" | "placeholder" | "skills">

// The face that a skeleton of each page drew in this load. The route draws
// one before the run row, and the page one more until its stream is in: the
// second keeps the face of the first, so the Skills button and the composer
// change once, with the page, and not when the row comes in.
const drawnFaces = new Map<string, DrawnFace>()

/** The face that a skeleton of `key` drew in this load, if one did. */
export function drawnFace(key: string | undefined): DrawnFace | undefined {
  return key === undefined ? undefined : drawnFaces.get(key)
}

export function drawFace(key: string, face: DrawnFace) {
  drawnFaces.set(key, face)
}

/** The page of `keys` shows: its next load starts a new skeleton. */
export function forgetDrawnFaces(keys: readonly string[]) {
  for (const key of keys) drawnFaces.delete(key)
}

/** The size of an element as it changes, or null before it mounts. */
function useBox(): [KeptBox | null, React.RefCallback<HTMLElement>] {
  const [element, setElement] = React.useState<HTMLElement | null>(null)
  const [box, setBox] = React.useState<KeptBox | null>(null)
  React.useEffect(() => {
    if (element === null) return
    const observer = new ResizeObserver(() =>
      setBox((last) =>
        last?.width === element.clientWidth &&
        last.height === element.offsetHeight
          ? last
          : { width: element.clientWidth, height: element.offsetHeight },
      ),
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [box, setElement]
}

/**
 * Keeps the face of the run page as it shows. Give the returned refs to the
 * top row of the header and to the box of the composer. With no keys, it
 * keeps nothing. While `rest` is false (the field holds text), it keeps the
 * composer height of the last rest.
 */
export function useKeptFace({
  keys,
  composer,
  placeholder,
  skills,
  rest,
}: {
  keys: readonly string[] | null
  composer: boolean
  placeholder: string
  skills: boolean
  rest: boolean
}): {
  headerRow: React.RefCallback<HTMLElement>
  composerBox: React.RefCallback<HTMLElement>
} {
  const [header, headerRow] = useBox()
  const [box, composerBox] = useBox()
  const keyList = keys?.join("\n") ?? null
  React.useEffect(() => {
    if (keyList === null || header === null) return
    const keys = keyList.split("\n")
    const kept = keptRunFace(keys[0])
    keepRunFace(keys, {
      composer,
      placeholder,
      skills,
      header,
      box: !composer ? null : rest && box !== null ? box : (kept?.box ?? null),
    })
  }, [keyList, composer, placeholder, skills, header, box, rest])
  return { headerRow, composerBox }
}
