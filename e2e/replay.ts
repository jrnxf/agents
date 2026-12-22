// The replay loop of the live run page. It plays the tape of a real run
// (scripts/tape.ts) in the fake service at its recorded pace, opens the run
// page in Chromium, and writes what the page showed:
//
//   video.webm      the page as a person saw it
//   sheet-NN.png    frame sheets of the transcript, a frame each 1/fps s,
//                   with the video time on each frame
//   frames.json     the frame log of support/live-frames.ts
//   cast/, cast.tsv with --cast: every painted frame as a jpg, and its time
//   report.md       the findings of the live run checks, at video times
//   index.html      the video, the sheets and the findings on one page
//
//   bun run replay <tape> [--cap-gap 2] [--from <s>] [--to <s>] [--fps 2]
//                  [--out <dir>] [--compare <git ref>] [--no-build] [--cast]
//
// --cap-gap cuts each quiet gap of the tape to that many seconds (0 keeps
// the real pace). --from and --to keep one part of the tape, in seconds of
// the tape. --compare also plays the tape on the web build of a git ref,
// and index.html shows both videos side by side. The service code is this
// checkout's for both: --compare compares the UI. --cast records each painted
// frame (about 60 a second, as the video holds only 25) and costs about 1.4GB
// of disk for a 327s run.
//
// It exits 1 when a check found something, so an agent can loop on it.
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test"
import { $ } from "bun"
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { SESSION_COOKIE } from "../platform/http/guards"
import {
  capGaps,
  parseTape,
  tapeDuration,
  windowTape,
  type Tape,
} from "../platform/runtime/tape-runner"
import { startFakeService, tapeInput } from "../scripts/fake-service"
import {
  fallingNumbers,
  liveShifts,
  liveWindow,
  rowLives,
  shortStates,
} from "./support/live-checks"
import { watchLiveStates, type Frame, type Shift } from "./support/live-frames"
import { signedInState } from "./support/session"

const root = join(import.meta.dir, "..")
const viewport = { width: 1280, height: 900 }

type Options = {
  tape: Tape
  tapeName: string
  fps: number
  out: string
  staticDir: string
  label: string
  cast: boolean
}

type Result = {
  label: string
  dir: string
  findings: string[]
  frames: number
  seconds: number
  sheets: string[]
}

function log(line: string): void {
  console.log(`[replay ${new Date().toISOString().slice(11, 19)}] ${line}`)
}

async function playOnce(options: Options): Promise<Result> {
  const { out } = options
  await mkdir(out, { recursive: true })
  const service = await startFakeService({
    port: 0,
    recording: "echo-read",
    delayMs: 30,
    tape: options.tape,
    staticDir: options.staticDir,
  })
  const browser = await chromium.launch()
  try {
    const contextStart = Date.now()
    const context = await browser.newContext({
      viewport,
      recordVideo: { dir: out, size: viewport },
      storageState: signedInState(service.session),
    })
    const page = await context.newPage()
    const cast = options.cast ? await startCast(context, page, out) : null
    await page.addInitScript(watchLiveStates)
    const origin = new URL(service.url).origin
    const response = await fetch(`${origin}/api/runs`, {
      method: "POST",
      headers: {
        origin,
        cookie: `${SESSION_COOKIE}=${service.session}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ agentId: "echo", input: tapeInput }),
    })
    if (response.status !== 201) {
      throw new Error(`POST /api/runs answered ${response.status}.`)
    }
    const { run } = (await response.json()) as { run: { id: string } }
    log(
      `${options.label}: playing ${tapeDuration(options.tape) / 1000}s of tape`,
    )
    await page.goto(`${origin}/runs/${run.id}`)
    await page
      .locator(
        "[data-slot=run-view][data-run-state=succeeded], [data-slot=run-view][data-run-state=failed], [data-slot=run-view][data-run-state=cancelled]",
      )
      .first()
      .waitFor({
        state: "attached",
        timeout: tapeDuration(options.tape) + 60_000,
      })
    // The end state, as a person sees it after the run.
    await page.waitForTimeout(1500)
    const seen = await page.evaluate(() => {
      const scroller = document.querySelector(
        "[data-slot=run-view] [data-slot=message-scroller-viewport]",
      )
      const outer = scroller?.getBoundingClientRect()
      // The transcript is a centered column in the scroller. Its first
      // element that is narrower than the scroller gives the column, so
      // the sheets show the text and not the empty sides.
      let column: Element | null | undefined = scroller?.firstElementChild
      while (
        column !== null &&
        column !== undefined &&
        outer !== undefined &&
        column.getBoundingClientRect().width >= outer.width - 1
      ) {
        column = column.firstElementChild
      }
      const inner = column?.getBoundingClientRect()
      const box =
        outer === undefined
          ? undefined
          : inner === undefined
            ? outer
            : {
                x: Math.max(outer.x, inner.x - 16),
                y: outer.y,
                width: Math.min(outer.width, inner.width + 32),
                height: outer.height,
              }
      return {
        frames: Reflect.get(window, "liveFrames") as Frame[],
        shifts: Reflect.get(window, "liveShifts") as Shift[],
        timeOrigin: performance.timeOrigin,
        box:
          box === undefined
            ? null
            : { x: box.x, y: box.y, width: box.width, height: box.height },
      }
    })
    // Stop the cast first: the video closes with the context.
    await cast?.stop()
    const video = page.video()
    await context.close()
    const videoPath = join(out, "video.webm")
    if (video !== null) await rename(await video.path(), videoPath)

    // The page clock of the first video frame, so each finding names the
    // time to look at in the video and on the sheets.
    const zero = contextStart - seen.timeOrigin
    const { before, frames } = liveWindow(seen.frames)
    const lives = rowLives(frames, before)
    const findings = [
      ...shortStates(lives, zero),
      ...fallingNumbers(frames, lives),
      ...liveShifts(seen.shifts, frames, zero),
    ]
    await writeFile(
      join(out, "frames.json"),
      JSON.stringify({
        zero,
        timeOrigin: seen.timeOrigin,
        frames: seen.frames,
        shifts: seen.shifts,
      }),
    )
    const sheets = await frameSheets(
      browser,
      videoPath,
      out,
      options.fps,
      seen.box,
    )
    const seconds = ((seen.frames.at(-1)?.at ?? zero) - zero) / 1000
    return {
      label: options.label,
      dir: out,
      findings,
      frames: seen.frames.length,
      seconds,
      sheets,
    }
  } finally {
    await browser.close()
    await service.stop()
  }
}

// A CDP screencast of the page, each painted frame as a jpg in cast/. A line
// of cast.tsv holds the file name and the frame time in seconds since the
// epoch (CDP metadata.timestamp). The cast time of a frame in the video
// clock is ts * 1000 - timeOrigin - zero (both in frames.json).
async function startCast(
  context: BrowserContext,
  page: Page,
  out: string,
): Promise<{ stop: () => Promise<void> }> {
  const dir = join(out, "cast")
  await mkdir(dir, { recursive: true })
  const session = await context.newCDPSession(page)
  const lines: string[] = []
  const writes: Promise<number>[] = []
  session.on("Page.screencastFrame", (frame) => {
    // Chromium sends no next frame before the ack, so ack first.
    void session
      .send("Page.screencastFrameAck", { sessionId: frame.sessionId })
      .catch(() => {})
    const name = `c-${String(lines.length).padStart(6, "0")}.jpg`
    lines.push(`${name}\t${frame.metadata.timestamp}`)
    writes.push(Bun.write(join(dir, name), Buffer.from(frame.data, "base64")))
  })
  await session.send("Page.startScreencast", {
    format: "jpeg",
    quality: 85,
    everyNthFrame: 1,
  })
  return {
    stop: async () => {
      await session.send("Page.stopScreencast").catch(() => {})
      // The files and the list are complete only when each write is done.
      await Promise.all(writes)
      await writeFile(join(out, "cast.tsv"), `${lines.join("\n")}\n`)
    },
  }
}

// Sheets of 4 by 5 frames of the transcript, each frame labeled with its
// video time, so a finding at a time leads to its frame. ffmpeg cuts the
// frames, and Chromium lays out the sheets, so no font build of ffmpeg is
// needed.
async function frameSheets(
  browser: Browser,
  video: string,
  out: string,
  fps: number,
  box: { x: number; y: number; width: number; height: number } | null,
): Promise<string[]> {
  const frameDir = await mkdtemp(join(tmpdir(), "replay-frames-"))
  try {
    const crop =
      box === null
        ? ""
        : `,crop=${Math.round(box.width)}:${Math.round(box.height)}:${Math.round(box.x)}:${Math.round(box.y)}`
    await $`ffmpeg -loglevel error -y -i ${video} -vf ${`fps=${fps}${crop},scale=420:-2`} ${join(frameDir, "f-%05d.png")}`
    const names = (await readdir(frameDir)).toSorted()
    const page = await browser.newPage({
      viewport: { width: 1760, height: 400 },
    })
    const sheets: string[] = []
    const perSheet = 20
    for (let first = 0; first < names.length; first += perSheet) {
      const tiles = await Promise.all(
        names.slice(first, first + perSheet).map(async (name, index) => {
          const png = await readFile(join(frameDir, name))
          // The fps filter puts frame n at n/fps seconds.
          const secs = (first + index) / fps
          return `<figure><img src="data:image/png;base64,${png.toString("base64")}"><figcaption>${secs.toFixed(1)}s</figcaption></figure>`
        }),
      )
      await page.setContent(`<style>
body{margin:0;background:#888;font:600 15px ui-monospace,monospace}
main{display:grid;grid-template-columns:repeat(4,420px);gap:4px;padding:4px}
figure{margin:0;position:relative}img{display:block;width:420px}
figcaption{position:absolute;top:4px;left:4px;background:rgb(0 0 0/.7);color:#fff;padding:1px 5px;border-radius:3px}
</style><main>${tiles.join("")}</main>`)
      const name = `sheet-${String(sheets.length + 1).padStart(2, "0")}.png`
      await page.locator("main").screenshot({ path: join(out, name) })
      sheets.push(name)
    }
    await page.close()
    return sheets
  } finally {
    await rm(frameDir, { recursive: true, force: true })
  }
}

function reportText(tapeName: string, results: Result[]): string {
  const lines = [`# Replay of ${tapeName}`, ""]
  for (const result of results) {
    lines.push(
      `## ${result.label}`,
      "",
      `${result.frames} painted frames over ${result.seconds.toFixed(1)}s. Sheets: ${result.sheets.join(", ")}.`,
      "",
      ...(result.findings.length === 0
        ? ["No finding."]
        : result.findings.map((finding) => `- ${finding}`)),
      "",
    )
  }
  return lines.join("\n")
}

function escape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
}

function countFindings(count: number): string {
  if (count === 0) return "No finding"
  return count === 1 ? "1 finding" : `${count} findings`
}

// A finding that starts with its video time gets a button that moves the
// videos to just before that time.
function findingHtml(finding: string): string {
  const match = /^at (\d+)ms, /.exec(finding)
  if (match === null) return escape(finding)
  const secs = Number(match[1]) / 1000
  return `<button class="at" data-at="${secs}">${secs.toFixed(1)}s</button> ${escape(finding.slice(match[0].length))}`
}

// The page that the owner opens: the videos side by side, played together,
// then the findings and the sheets of each.
function indexHtml(tapeName: string, results: Result[], root: string): string {
  const rel = (result: Result, name: string) =>
    `${result.dir === root ? "" : `${basename(result.dir)}/`}${name}`
  const columns = results
    .map(
      (result) => `<section>
<h2>${escape(result.label)}</h2>
<video src="${rel(result, "video.webm")}" muted playsinline controls></video>
<p class="mut">${result.frames} painted frames over ${result.seconds.toFixed(1)}s</p>
<h3>${countFindings(result.findings.length)}</h3>
<ul>${result.findings.map((finding) => `<li>${findingHtml(finding)}</li>`).join("")}</ul>
</section>`,
    )
    .join("\n")
  const sheets = results
    .map(
      (
        result,
      ) => `<details><summary>Frame sheets: ${escape(result.label)}</summary>
${result.sheets.map((sheet) => `<img src="${rel(result, sheet)}" alt="" loading="lazy">`).join("\n")}
</details>`,
    )
    .join("\n")
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Run replay</title>
<style>
:root{--bg:#fafaf9;--fg:#1c1917;--mut:#57534e;--line:#e7e5e4}
@media (prefers-color-scheme:dark){:root{--bg:#0c0a09;--fg:#f5f5f4;--mut:#a8a29e;--line:#292524}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,sans-serif}
main{max-width:1400px;margin:0 auto;padding:24px 16px 64px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:0 0 8px}h3{font-size:14px;margin:12px 0 4px}
.mut{color:var(--mut)}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;margin-top:16px}
video,img{width:100%;border:1px solid var(--line);border-radius:6px;background:#000}
li{font:12px/1.5 ui-monospace,monospace;margin-bottom:6px;overflow-wrap:anywhere}
button.at{font:600 12px/1 ui-monospace,monospace;padding:3px 6px;margin-right:4px}details{margin-top:16px}img{margin-top:8px}
button{font:inherit;padding:6px 12px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);cursor:pointer}
</style></head><body><main>
<h1>Replay of ${escape(tapeName)}</h1>
<p class="mut">A real run, played at its recorded pace in the local service. A time button moves the videos to 1s before that finding.</p>
${results.length > 1 ? '<button id="play">Play both</button>' : ""}
<div class="grid">${columns}</div>
${sheets}
</main>
<script>
const play = document.getElementById("play")
if (play) play.onclick = () => document.querySelectorAll("video").forEach((v) => { v.currentTime = 0; v.play() })
document.querySelectorAll("button.at").forEach((button) => {
  button.onclick = () => document.querySelectorAll("video").forEach((v) => {
    v.pause()
    v.currentTime = Math.max(0, Number(button.dataset.at) - 1)
  })
})
</script>
</body></html>
`
}

// The web build of a git ref, in a folder of its own.
async function buildRef(ref: string, into: string): Promise<void> {
  const tree = await mkdtemp(join(tmpdir(), "replay-ref-"))
  try {
    await $`git -C ${root} worktree add --detach ${tree} ${ref}`.quiet()
    // The tree has no node_modules, so a link does not nest one in another.
    await symlink(join(root, "node_modules"), join(tree, "node_modules"))
    await $`bunx vite build --config ${join(tree, "web/vite.config.ts")} --outDir ${into} --emptyOutDir`.quiet()
  } finally {
    await $`git -C ${root} worktree remove --force ${tree}`.quiet().nothrow()
    await rm(tree, { recursive: true, force: true })
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: {
      "cap-gap": { type: "string", default: "2" },
      from: { type: "string" },
      to: { type: "string" },
      fps: { type: "string", default: "2" },
      out: { type: "string" },
      compare: { type: "string" },
      "no-build": { type: "boolean", default: false },
      cast: { type: "boolean", default: false },
    },
    allowPositionals: true,
  })
  const [tapePath] = positionals
  if (tapePath === undefined) {
    console.error(
      "Usage: bun run replay <tape> [--cap-gap 2] [--from <s>] [--to <s>] [--fps 2] [--out <dir>] [--compare <ref>] [--no-build] [--cast]",
    )
    return 2
  }
  const started = Date.now()
  let tape = parseTape(await readFile(tapePath, "utf8"))
  if (values.from !== undefined || values.to !== undefined) {
    tape = windowTape(
      tape,
      Number(values.from ?? 0) * 1000,
      values.to === undefined ? tapeDuration(tape) : Number(values.to) * 1000,
    )
  }
  const cap = Number(values["cap-gap"])
  if (cap > 0) tape = capGaps(tape, cap * 1000)
  const tapeName = basename(tapePath).replace(/\.tape$/, "")
  const out = resolve(
    values.out ??
      join(
        root,
        "replays",
        `${tapeName}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`,
      ),
  )
  await mkdir(out, { recursive: true })

  if (!values["no-build"]) {
    log("building web")
    await $`bun run build`.cwd(root).quiet()
  }
  const fps = Number(values.fps)
  const results: Result[] = []
  if (values.compare !== undefined) {
    log(`building web of ${values.compare}`)
    const baseDist = join(out, "base-dist")
    await buildRef(values.compare, baseDist)
    results.push(
      await playOnce({
        tape,
        tapeName,
        fps,
        out: join(out, "before"),
        staticDir: baseDist,
        label: `Before (${values.compare})`,
        cast: values.cast,
      }),
    )
    await rm(baseDist, { recursive: true, force: true })
    results.push(
      await playOnce({
        tape,
        tapeName,
        fps,
        out: join(out, "after"),
        staticDir: join(root, "web/dist"),
        label: "After (this checkout)",
        cast: values.cast,
      }),
    )
  } else {
    results.push(
      await playOnce({
        tape,
        tapeName,
        fps,
        out,
        staticDir: join(root, "web/dist"),
        label: "This checkout",
        cast: values.cast,
      }),
    )
  }
  await writeFile(join(out, "report.md"), reportText(tapeName, results))
  await writeFile(join(out, "index.html"), indexHtml(tapeName, results, out))
  const last = results.at(-1)
  log(`done in ${((Date.now() - started) / 1000).toFixed(1)}s: ${out}`)
  for (const result of results) {
    log(`${result.label}: ${countFindings(result.findings.length)}`)
    for (const finding of result.findings) console.log(`  - ${finding}`)
  }
  return last !== undefined && last.findings.length > 0 ? 1 : 0
}

process.exit(await main())
