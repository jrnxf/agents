// The face of a run page at rest on the last visit, kept by run, so the
// run skeleton draws that page before its run row loads: the composer or
// none, its placeholder and Skills button, and the heights of the header
// row and the composer. A long title wraps the header to two lines on a
// phone, and the model menu of the run can wrap the composer foot.

import * as React from "react"

import { recall, remember } from "@/lib/remember"

const RUN_FACES = "run-faces"

/** The faces that the browser keeps, one per key. A tip keeps two keys
 *  (the run and its thread), so this holds about 25 to 50 runs. An older
 *  one gets the default. */
const KEPT_FACES = 50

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

/**
 * The key of the thread page of a chat: it shows the tip of the chat. The
 * skeleton reads it by the thread id of the link, and the run page writes it
 * by the chain. The two match for every link in the app. A hand-typed link to
 * a later run of the chain gets the default skeleton.
 */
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

/** Keeps the face of the pages of `keys`, as the newest of the kept faces:
 *  a visit moves them to the end, so the cut drops the least recently
 *  visited runs. */
function keepRunFace(keys: readonly string[], face: KeptRunFace) {
  const faces = keptFaces()
  const text = JSON.stringify(face)
  const last = Object.keys(faces).slice(-keys.length)
  if (
    keys.every(
      (key, index) =>
        last[index] === key && JSON.stringify(faces[key]) === text,
    )
  ) {
    return
  }
  const others = Object.entries(faces).filter(([key]) => !keys.includes(key))
  remember(
    RUN_FACES,
    Object.fromEntries(
      [...others, ...keys.map((key) => [key, face] as const)].slice(
        -KEPT_FACES,
      ),
    ),
  )
}

/** What a run skeleton draws of the composer. */
export type DrawnFace = Pick<KeptRunFace, "composer" | "placeholder" | "skills">

// The face that a skeleton of each page drew in this load. The route draws
// one before the run row, and the page one more until its stream is in: the
// second keeps the face of the first until it has the row, so the Skills
// button and the composer change at most once.
const drawnFaces = new Map<string, DrawnFace>()
// The skeletons of each key on screen now.
const shownSkeletons = new Map<string, number>()

/** The face that a skeleton of `key` drew in this load, if one did. */
export function drawnFace(key: string | undefined): DrawnFace | undefined {
  return key === undefined ? undefined : drawnFaces.get(key)
}

/**
 * Keeps the face that a skeleton of `key` draws, while it shows. When the
 * last skeleton of the key goes and no other comes in its place in the same
 * task, the load ended (or the owner left it), so the face goes too.
 */
export function useDrawnFace(key: string | undefined, face: DrawnFace) {
  React.useEffect(() => {
    if (key !== undefined) drawnFaces.set(key, face)
  })
  React.useEffect(() => {
    if (key === undefined) return
    shownSkeletons.set(key, (shownSkeletons.get(key) ?? 0) + 1)
    return () => {
      const left = (shownSkeletons.get(key) ?? 1) - 1
      if (left > 0) {
        shownSkeletons.set(key, left)
        return
      }
      shownSkeletons.delete(key)
      setTimeout(() => {
        if (!shownSkeletons.has(key)) drawnFaces.delete(key)
      }, 0)
    }
  }, [key])
}

/** The page of `keys` shows: its next load starts a new skeleton. */
export function forgetDrawnFaces(keys: readonly string[]) {
  for (const key of keys) drawnFaces.delete(key)
}

/**
 * The size of an element as it changes, or null before it mounts. A hidden
 * element (0 wide) keeps the last size.
 */
function useBox(): [KeptBox | null, React.RefCallback<HTMLElement>] {
  const [element, setElement] = React.useState<HTMLElement | null>(null)
  const [box, setBox] = React.useState<KeptBox | null>(null)
  React.useEffect(() => {
    if (element === null) return
    const resizes = new ResizeObserver(() => {
      const width = element.clientWidth
      if (width === 0) return
      const height = element.offsetHeight
      setBox((last) =>
        last?.width === width && last.height === height
          ? last
          : { width, height },
      )
    })
    resizes.observe(element)
    return () => resizes.disconnect()
  }, [element])
  return [box, setElement]
}

/** The wait after the last change of the face before the store gets it, so
 *  a window resize or a growing composer writes it once. */
const SAVE_DELAY = 300

type Unsaved = {
  keys: readonly string[]
  face: Omit<KeptRunFace, "box">
  box: KeptBox | null
  rest: boolean
}

/** Writes an unsaved face. While the composer is not at rest, the face
 *  keeps the composer height of the last rest. */
function save({ keys, face, box, rest }: Unsaved) {
  keepRunFace(keys, {
    ...face,
    box: !face.composer
      ? null
      : rest && box !== null
        ? box
        : (keptRunFace(keys[0])?.box ?? null),
  })
}

/**
 * Keeps the face of the run page as it shows. Give `headerRow` to the top
 * row of the header, `composerBox` to the box of the composer, and
 * `composerRest` to the `onRest` of the composer. With no keys, it keeps
 * nothing. It writes the store once the face holds still for SAVE_DELAY,
 * and at once when the page goes.
 */
export function useKeptFace({
  keys,
  composer,
  placeholder,
  skills,
}: {
  keys: readonly string[] | null
  composer: boolean
  placeholder: string
  skills: boolean
}): {
  headerRow: React.RefCallback<HTMLElement>
  composerBox: React.RefCallback<HTMLElement>
  composerRest: (rest: boolean) => void
} {
  const [header, headerRow] = useBox()
  const [box, composerBox] = useBox()
  const [rest, composerRest] = React.useState(true)
  const unsaved = React.useRef<Unsaved | null>(null)
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const flush = React.useCallback(() => {
    clearTimeout(timer.current)
    const face = unsaved.current
    unsaved.current = null
    if (face !== null) save(face)
  }, [])
  const keyList = keys?.join("\n") ?? null
  React.useEffect(() => {
    if (keyList === null || header === null) return
    // A face of other keys goes to the store first.
    if (unsaved.current?.keys.join("\n") !== keyList) flush()
    unsaved.current = {
      keys: keyList.split("\n"),
      face: { composer, placeholder, skills, header },
      box,
      rest,
    }
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, SAVE_DELAY)
  }, [keyList, composer, placeholder, skills, header, box, rest, flush])
  // A full load of another page ends this one with no unmount. A browser can
  // also discard a hidden tab with no pagehide, so a hidden page saves too.
  React.useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") flush()
    }
    window.addEventListener("pagehide", flush)
    document.addEventListener("visibilitychange", hidden)
    return () => {
      window.removeEventListener("pagehide", flush)
      document.removeEventListener("visibilitychange", hidden)
      flush()
    }
  }, [flush])
  return { headerRow, composerBox, composerRest }
}
