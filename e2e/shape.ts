// The shape check of a skeleton. A dev web build reads the fake thread
// source in the page, and the fake service serves it. The check holds the
// data of the page a few seconds, so the skeleton shows, then lets it load.
// It opens each page twice: a first visit with an empty browser store, and
// a repeat visit that reads what the first one saved.
//
// Two pages:
// - `new-thread` (the default): the protocol new thread page, on a phone.
//   The check holds the fake thread source.
// - `run`: the run page, at any width, for three kinds of run: one with a
//   workspace (a composer with the Skills button), one with no workspace (a
//   composer with no Skills button) and one whose workspace went (no
//   composer). The check holds the run row. It visits each kind once, then
//   each kind again, so a repeat visit follows a visit of another kind.
//
// It writes:
//
//   shape.json             each frame where a part moved, with the top and
//                          the height of each part
//   <visit>-skeleton.png   the skeleton, before the data loads
//   <visit>-loaded.png     the page, after it loads
//   report.md              the top and the height of each part before and after load
//
//   bun run shape [--page new-thread|run] [--width 195] [--height 700]
//                 [--hold 3000] [--out <dir>] [--no-build]
//
// It exits 1 when a part has another top or height after load, so an agent
// can loop on it. On the run page only the repeat visits count: a first
// visit cannot know the run. It exits 2 when it cannot measure: a width of
// 768px or more on the new thread page, a failed build, a timeout, a missing
// part or an error in the page.
import { type Browser, chromium, type Page } from "@playwright/test"
import { $ } from "bun"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { startFakeService } from "../scripts/fake-service"
import { signedInState } from "./support/session"

import type {
  ApiRunWorkspace,
  RunDetailResponse,
} from "../platform/http/api-types"

const root = join(import.meta.dir, "..")
// Out of web/dist: the package check fails on a build with the fake source.
const devDist = join(root, "build/web-dev")
// The run page needs no fake source, so it gets a production build: a dev
// build runs each effect twice (StrictMode), and on a read slower than the
// first paint wait that cancels the read of the run.
const shapeDist = join(root, "build/web-shape")

// From 768px (48rem, PHONE_QUERY) up, the new thread page draws the desktop
// layout, which has other parts.
const PHONE_MAX = 767

type Box = { top: number; height: number }
type Frame = { t: number; busy: boolean } & Partial<Record<string, Box>>

/**
 * A page that the check measures: its screen, and the parts of the frame
 * that the skeleton and the page share. Each part is an expression of the
 * screen `s` and `busy`, true while the skeleton shows.
 */
type Screen = {
  screen: string
  parts: Record<string, string>
  /** True when a part may be on neither the skeleton nor the page. */
  optional: boolean
  /**
   * True to check each skeleton that showed. The run page shows two: the
   * one of the route, before the run row, and the one of the page, until
   * the stream of the run is in. False checks only the last one.
   */
  everySkeleton: boolean
}

const NEW_THREAD: Screen = {
  screen: "new-thread",
  // The header, the repository label and the chips of the column, and the
  // composer.
  parts: {
    header: `s.children[0]`,
    label: `s.children[1]?.children[0]`,
    chips: `s.children[1]?.children[1]`,
    composer: `s.children[2]?.firstElementChild`,
  },
  optional: false,
  everySkeleton: false,
}

const RUN: Screen = {
  screen: "run",
  // The header, the chat under it, the composer, when the run has one, and
  // its Skills button, when the run has a workspace.
  parts: {
    header: `s.querySelector("header")`,
    chat: `busy ? s.children[1] : s.querySelector('[data-slot="run-view"]')?.firstElementChild?.children[1]`,
    composer: `s.querySelector('[data-slot="composer-area"] > .mx-auto')`,
    // The Skills button of a run with a workspace.
    skills: `s.querySelector('[data-slot="composer-skills"], [data-slot="composer-area"] button[aria-label="Skills"]')`,
  },
  optional: true,
  everySkeleton: true,
}

/** Samples the parts at each animation frame and keeps a frame when one moved. */
function watchParts({ screen, parts }: Screen): string {
  return `(() => {
  const frames = (window.shapeFrames = [])
  let last = ""
  const sample = () => {
    const s = document.querySelector('[data-screen="${screen}"]')
    if (s) {
      const busy = s.hasAttribute("aria-busy")
      const frame = { t: Math.round(performance.now()), busy }
      ${Object.entries(parts)
        .map(
          ([name, path]) => `{
        const el = ${path}
        if (el) {
          const b = el.getBoundingClientRect()
          frame.${name} = { top: Math.round(b.top * 100) / 100, height: Math.round(b.height * 100) / 100 }
        }
      }`,
        )
        .join("\n")}
      const key = JSON.stringify({ ...frame, t: 0 })
      if (key !== last) { last = key; frames.push(frame) }
    }
    requestAnimationFrame(sample)
  }
  requestAnimationFrame(sample)
})()`
}

function log(line: string): void {
  console.log(`[shape ${new Date().toISOString().slice(11, 19)}] ${line}`)
}

/** The parts that are not in the skeleton frame or the loaded frame. */
function missing(screen: Screen, skeleton?: Frame, loaded?: Frame): string[] {
  if (skeleton === undefined || loaded === undefined) {
    return [
      ...(skeleton === undefined ? ["no skeleton frame"] : []),
      ...(loaded === undefined ? ["no loaded frame"] : []),
    ]
  }
  if (screen.optional) return []
  return Object.keys(screen.parts).flatMap((part) => [
    ...(skeleton[part] === undefined ? [`${part}: not in the skeleton`] : []),
    ...(loaded[part] === undefined ? [`${part}: not on the loaded page`] : []),
  ])
}

/** The parts of a loaded frame whose top or height differ in the skeleton.
 *  On a screen with optional parts, a part on only one of them moved. */
function moved(screen: Screen, skeleton: Frame, loaded: Frame): string[] {
  return Object.keys(screen.parts).flatMap((part) => {
    const a = skeleton[part]
    const b = loaded[part]
    if (a === undefined && b === undefined) return []
    if (a === undefined || b === undefined) {
      return screen.optional
        ? [
            a === undefined
              ? `${part}: not in the skeleton, ${b?.height}px on the page`
              : `${part}: ${a.height}px in the skeleton, not on the page`,
          ]
        : []
    }
    return a.top === b.top && a.height === b.height
      ? []
      : [
          `${part}: top ${a.top}px to ${b.top}px, height ${a.height}px to ${b.height}px`,
        ]
  })
}

type Visit = {
  name: string
  /** False for a visit that only reports, and does not set the exit code. */
  counts: boolean
  frames: Frame[]
  /** Each skeleton frame that the check compares with the loaded one. */
  skeletons: Frame[]
  loaded?: Frame
}

async function visit(
  page: Page,
  screen: Screen,
  name: string,
  counts: boolean,
  out: string,
): Promise<Visit> {
  // The frames tell the skeleton: a short one can go before a locator
  // sees it.
  await page.waitForFunction(() =>
    (window as unknown as { shapeFrames: Frame[] }).shapeFrames.some(
      (frame) => frame.busy,
    ),
  )
  await page.screenshot({ path: join(out, `${name}-skeleton.png`) })
  await page.waitForFunction(
    () =>
      (window as unknown as { shapeFrames: Frame[] }).shapeFrames.at(-1)
        ?.busy === false,
  )
  // The page settles: its fonts and its last layout.
  await page.waitForTimeout(1500)
  await page.screenshot({ path: join(out, `${name}-loaded.png`) })
  const frames = await page.evaluate(
    () => (window as unknown as { shapeFrames: Frame[] }).shapeFrames,
  )
  const busy = frames.filter((frame) => frame.busy)
  const last = busy.at(-1)
  const skeletons = screen.everySkeleton
    ? uniqueFrames(busy)
    : last === undefined
      ? []
      : [last]
  const loaded = frames.at(-1)
  return { name, counts, frames, skeletons, loaded }
}

/** The frames with another shape than each one before them. */
function uniqueFrames(frames: Frame[]): Frame[] {
  const seen = new Set<string>()
  return frames.filter((frame) => {
    const key = JSON.stringify({ ...frame, t: 0 })
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** The run kinds of the run page, each as a change of its run row. */
const RUN_KINDS = {
  // A run that ended and keeps its workspace: a follow-up composer with the
  // Skills button.
  workspace: (row: RunDetailResponse) => ({
    ...row,
    run: { ...row.run, workspace: workspaceOf("kept") },
  }),
  // A run of an agent with no workspace: a composer with no Skills button.
  composer: (row: RunDetailResponse) => row,
  // A run whose workspace went: no follow-up, so no composer.
  "no-composer": (row: RunDetailResponse) => ({
    ...row,
    run: { ...row.run, workspace: workspaceOf("removed") },
  }),
} satisfies Record<string, (row: RunDetailResponse) => RunDetailResponse>
type RunKind = keyof typeof RUN_KINDS

function workspaceOf(state: ApiRunWorkspace["state"]): ApiRunWorkspace {
  return {
    state,
    keepUntil: null,
    removedReason: state === "removed" ? "keep_time" : null,
    container: null,
    copy: state === "removed" ? "gone" : "ok",
    repository: "example/shop",
    network: null,
    memory: null,
  }
}

/** Starts a run of `echo` and waits for its end. */
async function endedRun(origin: string, session: string): Promise<string> {
  const headers = {
    origin,
    cookie: `${signedInState(session).cookies[0]?.name}=${session}`,
    "content-type": "application/json",
  }
  const started = await fetch(`${origin}/api/runs`, {
    method: "POST",
    headers,
    body: JSON.stringify({ agentId: "echo", input: "shape" }),
  })
  if (started.status !== 201) {
    throw new Error(`POST /api/runs: ${started.status}`)
  }
  const { run } = (await started.json()) as { run: { id: string } }
  const deadline = performance.now() + 30_000
  while (performance.now() < deadline) {
    const detail = (await (
      await fetch(`${origin}/api/runs/${run.id}`, { headers })
    ).json()) as RunDetailResponse
    if (detail.run.state === "succeeded") return run.id
    if (detail.run.state === "failed" || detail.run.state === "cancelled") {
      throw new Error(`run ${run.id} ended ${detail.run.state}`)
    }
    await Bun.sleep(200)
  }
  throw new Error(`run ${run.id} did not end in 30s`)
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      page: { type: "string", default: "new-thread" },
      width: { type: "string", default: "195" },
      height: { type: "string", default: "700" },
      hold: { type: "string", default: "3000" },
      out: { type: "string" },
      "no-build": { type: "boolean", default: false },
    },
  })
  const screen =
    values.page === "run"
      ? RUN
      : values.page === "new-thread"
        ? NEW_THREAD
        : undefined
  if (screen === undefined) {
    throw new Error(`--page ${values.page}: give new-thread or run`)
  }
  const viewport = {
    width: Number(values.width),
    height: Number(values.height),
  }
  const widest = screen === RUN ? Infinity : PHONE_MAX
  if (!(viewport.width > 0 && viewport.width <= widest)) {
    throw new Error(
      `--width ${values.width}: give a phone width of ${PHONE_MAX}px or less`,
    )
  }
  const hold = Number(values.hold)
  const out = resolve(
    values.out ??
      join(
        root,
        "replays",
        `shape-${screen.screen}-${viewport.width}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`,
      ),
  )
  await mkdir(out, { recursive: true })
  const dist = screen === RUN ? shapeDist : devDist
  if (!values["no-build"]) {
    const config = join(root, "web/vite.config.ts")
    if (screen === RUN) {
      log("building the web")
      await $`bunx vite build --config ${config} --outDir ${dist} --emptyOutDir`.quiet()
    } else {
      log("building the dev web")
      await $`bunx vite build --config ${config} --mode development --outDir ${dist} --emptyOutDir`
        .env({ ...process.env, NODE_ENV: "development" })
        .quiet()
    }
  }
  const service = await startFakeService({
    port: 0,
    recording: "echo-read",
    // The runs of the run page end before the check opens them.
    delayMs: 0,
    staticDir: dist,
  })
  let browser: Browser | undefined
  try {
    browser = await chromium.launch()
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 2,
      storageState: signedInState(service.session),
    })
    await context.addInitScript(watchParts(screen))
    const page = await context.newPage()
    // An error in the page makes the measure worthless: the page may have
    // drawn an error screen, or nothing.
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.stack ?? error.message))
    const origin = new URL(service.url).origin
    const visits: Visit[] = []
    if (screen === NEW_THREAD) {
      // The skeleton shows while the fake source loads.
      await page.route("**/fake-source-*.js", async (route) => {
        await Bun.sleep(hold)
        await route.fallback()
      })
      await page.goto(`${origin}/threads/new`)
      visits.push(await visit(page, screen, "first", true, out))
      await page.reload()
      visits.push(await visit(page, screen, "repeat", true, out))
    } else {
      const runs = new Map<string, RunKind>()
      for (const kind of Object.keys(RUN_KINDS) as RunKind[]) {
        runs.set(await endedRun(origin, service.session), kind)
      }
      // The skeleton shows while the run row loads. Each read of a row gets
      // the change of its kind.
      await page.route(/\/api\/runs\/[^/?]+(\?.*)?$/, async (route) => {
        const id = new URL(route.request().url()).pathname.split("/").at(-1)
        const kind = runs.get(id ?? "")
        if (kind === undefined || route.request().method() !== "GET") {
          await route.fallback()
          return
        }
        await Bun.sleep(hold)
        const response = await route.fetch()
        const row = (await response.json()) as RunDetailResponse
        await route.fulfill({ response, json: RUN_KINDS[kind](row) })
      })
      for (const pass of ["first", "repeat"]) {
        for (const [id, kind] of runs) {
          await page.goto(`${origin}/runs/${id}`)
          visits.push(
            await visit(
              page,
              screen,
              `${kind}-${pass}`,
              pass === "repeat",
              out,
            ),
          )
        }
      }
    }
    await writeFile(join(out, "shape.json"), JSON.stringify(visits, null, 2))
    if (errors.length > 0) {
      throw new Error(
        `${errors.length} errors in the page, so the shape is not measured:\n${errors.join("\n")}`,
      )
    }

    const lines = [
      `# Shape of ${screen.screen} at ${viewport.width}x${viewport.height}`,
      "",
    ]
    let findings = 0
    let gaps = 0
    for (const { name, counts, skeletons, loaded } of visits) {
      // A skeleton column for each skeleton shape, with its time.
      const heads = skeletons.map((frame, index) =>
        skeletons.length === 1
          ? "Skeleton"
          : `Skeleton ${index + 1} (${frame.t}ms)`,
      )
      lines.push(
        `## ${name}${counts ? "" : " (reported, not counted)"}`,
        "",
        `| Part | ${[...heads, "Loaded"].join(" | ")} |`,
        `| --- | ${[...heads, "Loaded"].map(() => "---").join(" | ")} |`,
      )
      for (const part of Object.keys(screen.parts)) {
        const cell = (box: Box | undefined) =>
          box === undefined ? "none" : `${box.height}px at ${box.top}px`
        const cells = [...skeletons, loaded].map((frame) => cell(frame?.[part]))
        lines.push(`| ${part} | ${cells.join(" | ")} |`)
      }
      const lost =
        skeletons.length === 0
          ? missing(screen, undefined, loaded)
          : skeletons.flatMap((frame) => missing(screen, frame, loaded))
      const parts = [
        ...new Set(
          loaded === undefined
            ? []
            : skeletons.flatMap((frame) => moved(screen, frame, loaded)),
        ),
      ]
      gaps += lost.length
      if (counts) findings += parts.length
      lines.push("", ...[...lost, ...parts].map((part) => `- ${part}`), "")
    }
    await writeFile(join(out, "report.md"), lines.join("\n"))
    if (gaps > 0) throw new Error(`${gaps} missing parts: ${out}`)
    log(`${findings} moved parts: ${out}`)
    return findings > 0 ? 1 : 0
  } finally {
    await browser?.close()
    await service.stop()
  }
}

process.exit(
  await main().catch((error: unknown) => {
    console.error(error)
    return 2
  }),
)
