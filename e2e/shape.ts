import { TRUST_KEY } from "@jrnxf/agents/chat/client"
// The shape check of the protocol new thread page. A dev web build reads
// the fake thread source in the page, and the fake service serves it. The
// check holds the fake source a few seconds, so the skeleton shows, then
// lets it load. It opens the page twice: a first visit with an empty
// browser store, and a repeat visit that reads what the first one saved.
// It writes:
//
//   shape.json             each frame where a part moved, with the top and
//                          the height of each part
//   <visit>-skeleton.png   the skeleton, before the source loads
//   <visit>-loaded.png     the page, after it loads
//   report.md              the top and the height of each part before and after load
//
//   bun run shape [--width 195] [--height 700] [--hold 3000] [--out <dir>]
//                 [--trusted] [--long] [--no-build]
//
// With --trusted, the browser trusts every folder, so the page shows no
// trust row. With --long, the fake repositories get long names.
//
// It exits 1 when a part has another top or height after load on the repeat
// visit, so an agent can loop on it. The report lists the moves of the first
// visit too. It exits 2 when it cannot measure: a width of 768px or
// more, a failed build, a timeout or a missing part.
import { type Browser, chromium, type Page } from "@playwright/test"
import { $ } from "bun"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { startFakeService } from "../scripts/fake-service"
import { signedInState } from "./support/session"

const root = join(import.meta.dir, "..")
// Out of web/dist: the package check fails on a build with the fake source.
const devDist = join(root, "build/web-dev")

// From 768px (48rem, PHONE_QUERY) up, the page draws the desktop layout,
// which has other parts.
const PHONE_MAX = 767

// The parts of the page, in the frame that the skeleton and the page share:
// the header, the repository label, the chips and the trust row of the
// column, and the composer.
const PARTS = {
  header: `s.children[0]`,
  label: `s.children[1]?.children[0]`,
  chips: `s.children[1]?.children[1]`,
  trust: `s.children[1]?.children[2]`,
  composer: `s.children[2]?.firstElementChild`,
}
type Part = keyof typeof PARTS
// A part that shows only on some pages: the trust row shows for a folder
// that the browser does not trust. It must be in both frames or in neither.
const OPTIONAL: ReadonlySet<Part> = new Set(["trust"])

// The trusted folders of the page: the root holds every folder.
const TRUST_ALL = `localStorage.setItem(${JSON.stringify(TRUST_KEY)}, '["/"]')`

// The fake repository whose name --long makes long.
const SHORT_NAME = "example/race-timer"
const LONG_NAME = "example/race-timer-results-and-split-times-board"
type Box = { top: number; height: number }
type Frame = { t: number; busy: boolean } & Partial<Record<Part, Box>>

// Samples the parts at each animation frame and keeps a frame when one moved.
const watchParts = `(() => {
  const frames = (window.shapeFrames = [])
  let last = ""
  const sample = () => {
    const s = document.querySelector('[data-screen="new-thread"]')
    if (s) {
      const frame = { t: Math.round(performance.now()), busy: s.hasAttribute("aria-busy") }
      ${Object.entries(PARTS)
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

function log(line: string): void {
  console.log(`[shape ${new Date().toISOString().slice(11, 19)}] ${line}`)
}

/** The parts that are not in the skeleton frame or the loaded frame. */
function missing(skeleton?: Frame, loaded?: Frame): string[] {
  return (Object.keys(PARTS) as Part[]).flatMap((part) =>
    OPTIONAL.has(part)
      ? []
      : [
          ...(skeleton?.[part] === undefined
            ? [`${part}: not in the skeleton`]
            : []),
          ...(loaded?.[part] === undefined
            ? [`${part}: not on the loaded page`]
            : []),
        ],
  )
}

/** The parts of a loaded frame whose top or height differ in the skeleton. */
function moved(skeleton: Frame, loaded: Frame): string[] {
  return (Object.keys(PARTS) as Part[]).flatMap((part) => {
    const a = skeleton[part]
    const b = loaded[part]
    // An optional part that shows on one side only moves the page too.
    if (a === undefined && b === undefined) return []
    if (a === undefined) return [`${part}: only on the loaded page`]
    if (b === undefined) return [`${part}: only in the skeleton`]
    return a.top === b.top && a.height === b.height
      ? []
      : [
          `${part}: top ${a.top}px to ${b.top}px, height ${a.height}px to ${b.height}px`,
        ]
  })
}

async function visit(page: Page, name: string, out: string) {
  await page.locator('[data-screen="new-thread"][aria-busy]').waitFor()
  await page.screenshot({ path: join(out, `${name}-skeleton.png`) })
  await page.locator('[data-screen="new-thread"]:not([aria-busy])').waitFor()
  // The page settles: its fonts and its last layout.
  await page.waitForTimeout(1500)
  await page.screenshot({ path: join(out, `${name}-loaded.png`) })
  const frames = await page.evaluate(
    () => (window as unknown as { shapeFrames: Frame[] }).shapeFrames,
  )
  const skeleton = frames.findLast((frame) => frame.busy)
  const loaded = frames.at(-1)
  return { name, frames, skeleton, loaded }
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      width: { type: "string", default: "195" },
      height: { type: "string", default: "700" },
      hold: { type: "string", default: "3000" },
      out: { type: "string" },
      trusted: { type: "boolean", default: false },
      long: { type: "boolean", default: false },
      "no-build": { type: "boolean", default: false },
    },
  })
  const viewport = {
    width: Number(values.width),
    height: Number(values.height),
  }
  if (!(viewport.width > 0 && viewport.width <= PHONE_MAX)) {
    throw new Error(
      `--width ${values.width}: give a phone width of ${PHONE_MAX}px or less`,
    )
  }
  const out = resolve(
    values.out ??
      join(
        root,
        "replays",
        `shape-${viewport.width}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`,
      ),
  )
  await mkdir(out, { recursive: true })
  if (!values["no-build"]) {
    log("building the dev web")
    await $`bunx vite build --config ${join(root, "web/vite.config.ts")} --mode development --outDir ${devDist} --emptyOutDir`
      .env({ ...process.env, NODE_ENV: "development" })
      .quiet()
  }
  const service = await startFakeService({
    port: 0,
    recording: "echo-read",
    // The page starts no run, so the pace of the recording does not count.
    delayMs: 0,
    staticDir: devDist,
  })
  let browser: Browser | undefined
  try {
    browser = await chromium.launch()
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 2,
      storageState: signedInState(service.session),
    })
    await context.addInitScript(watchParts)
    if (values.trusted) await context.addInitScript(TRUST_ALL)
    const page = await context.newPage()
    // The skeleton shows while the fake source loads.
    await page.route("**/fake-source-*.js", async (route) => {
      await new Promise((done) => setTimeout(done, Number(values.hold)))
      if (!values.long) {
        await route.fallback()
        return
      }
      const response = await route.fetch()
      const body = (await response.text()).replaceAll(SHORT_NAME, LONG_NAME)
      await route.fulfill({ response, body })
    })
    const origin = new URL(service.url).origin
    await page.goto(`${origin}/threads/new`)
    const first = await visit(page, "first", out)
    await page.reload()
    const repeat = await visit(page, "repeat", out)
    const visits = [first, repeat]
    await writeFile(join(out, "shape.json"), JSON.stringify(visits, null, 2))

    const lines = [`# Shape at ${viewport.width}x${viewport.height}`, ""]
    let findings = 0
    let gaps = 0
    for (const { name, skeleton, loaded } of visits) {
      lines.push(
        `## ${name}`,
        "",
        "| Part | Skeleton | Loaded |",
        "| --- | --- | --- |",
      )
      for (const part of Object.keys(PARTS) as Part[]) {
        const cell = (box: Box | undefined) =>
          box === undefined ? "none" : `${box.height}px at ${box.top}px`
        lines.push(
          `| ${part} | ${cell(skeleton?.[part])} | ${cell(loaded?.[part])} |`,
        )
      }
      const lost = missing(skeleton, loaded)
      const parts =
        skeleton === undefined || loaded === undefined
          ? []
          : moved(skeleton, loaded)
      gaps += lost.length
      // A first visit has an empty store, so its skeleton cannot know the
      // shape. Only the repeat visit fails the check.
      if (name === "repeat") findings += parts.length
      lines.push("", ...[...lost, ...parts].map((part) => `- ${part}`), "")
    }
    await writeFile(join(out, "report.md"), lines.join("\n"))
    if (gaps > 0) throw new Error(`${gaps} missing parts: ${out}`)
    log(`${findings} moved parts on the repeat visit: ${out}`)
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
