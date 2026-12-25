// Runs every gate in parallel and prints only the output of the ones that fail.
// A check in `serial` runs after the parallel ones, one at a time: the package
// check and the browser tests each build the app and start their own servers.
//
//   bun preflight [--group checks|tests|browser]
//
// With no --group it runs every check. CI runs each group in its own job, at
// the same time (.github/workflows/ci.yml), so every check has a group.
import process from "node:process"
import { parseArgs } from "node:util"

const groups = ["checks", "tests", "browser"] as const
type Group = (typeof groups)[number]
type Check = { label: string; cmd: string[]; group: Group }

const allParallel: Check[] = [
  { label: "lint", cmd: ["bun", "run", "lint"], group: "checks" },
  { label: "format", cmd: ["bun", "run", "format:check"], group: "checks" },
  { label: "typecheck", cmd: ["bun", "run", "typecheck"], group: "checks" },
  { label: "tests", cmd: ["bun", "run", "test"], group: "tests" },
  {
    label: "registry",
    cmd: ["bun", "run", "registry:build"],
    group: "checks",
  },
  {
    label: "old names",
    cmd: ["bun", "run", "scripts/old-names.ts"],
    group: "checks",
  },
]

const allSerial: Check[] = [
  { label: "pack", cmd: ["bun", "run", "pack:check"], group: "checks" },
  {
    label: "browser tests",
    cmd: ["bun", "run", "test:e2e"],
    group: "browser",
  },
]

const { values } = parseArgs({ options: { group: { type: "string" } } })
const group = values.group
if (group !== undefined && !groups.some((one) => one === group)) {
  console.error(`--group is one of ${groups.join(", ")}, not ${group}.`)
  process.exit(2)
}
const chosen = (check: Check) => group === undefined || check.group === group
const parallel = allParallel.filter(chosen)
const serial = allSerial.filter(chosen)

// A test gate prints its counts on its result line. Each counter reads only
// the summary block at the end of the stream that its tool writes it to. When
// no block shows (a crash, or a new format), the line says so.
const counts: Record<string, (stdout: string, stderr: string) => string> = {
  tests: (_stdout, stderr) => bunCounts(stderr).text,
  "browser tests": (stdout) => playwrightCounts(stdout),
}

// The counts in a summary block. Both tools leave out the line of a count that
// is 0 (bun keeps pass and fail), so a missing count reads as 0.
function tally(
  block: string,
  pattern: RegExp,
  words: string[],
  extra: string[],
) {
  const found = new Map<string, number>()
  for (const [, n, word] of block.matchAll(pattern)) {
    if (word !== undefined) found.set(word, Number(n))
  }
  if (found.size === 0) return "no test counts found"
  const shown = [...words, ...extra.filter((w) => (found.get(w) ?? 0) > 0)]
  return shown.map((w) => `${found.get(w) ?? 0} ${w}`).join(", ")
}

// bun test writes its summary to stderr, after a blank line and above the line
// "Ran 87 tests across 9 files.": " 87 pass", " 1 skip", " 0 fail", " 1 error"
// (" 2 errors"). A run that crashes or calls process.exit prints no "Ran" line.
function bunCounts(stderr: string) {
  const out = Bun.stripANSI(stderr)
  const end = [...out.matchAll(/^Ran \d+ tests? across /gm)].at(-1)?.index
  if (end === undefined) return { ran: false, text: "no test counts found" }
  // Bun prints the pass line first. A test's own stderr can end in count lines
  // with no final newline, so the block starts at the last pass line.
  const head = out.slice(0, end)
  const start = [...head.matchAll(/^ \d+ pass$/gm)].at(-1)?.index
  if (start === undefined) return { ran: true, text: "no test counts found" }
  const pattern = /^ (\d+) (pass|skip|fail|todo|error)s?$/gm
  const words = ["pass", "skip", "fail"]
  return {
    ran: true,
    text: tally(head.slice(start), pattern, words, ["todo", "error"]),
  }
}

// The list reporter of Playwright writes its summary to stdout, as the lines
// after the last blank line: "  1 failed", a line for each failed test, then
// "  1 skipped" and "  41 passed (1.2m)". A test's own output comes before it.
function playwrightCounts(stdout: string) {
  const out = Bun.stripANSI(stdout).replaceAll("\r\n", "\n").trimEnd()
  const block = out.slice(out.lastIndexOf("\n\n") + 1)
  const pattern =
    /^ {2}(\d+) (passed|skipped|failed|flaky|did not run|interrupted)(?: \(.+\))?$/gm
  const extra = ["flaky", "did not run", "interrupted"]
  return tally(block, pattern, ["passed", "skipped", "failed"], extra)
}

async function run({ label, cmd }: Check) {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  const code = await proc.exited
  // A test that calls process.exit(0) ends bun test with exit 0 and no summary.
  const silent = label === "tests" && code === 0 && !bunCounts(stderr).ran
  const pass = code === 0 && !silent
  const count = counts[label]
  const note = count ? ` (${count(stdout, stderr)})` : ""
  console.log(`  ${pass ? "✅" : "🚨"} ${label}${note}`)
  const output = `${stdout}${stderr}`.trim()
  const why = "bun test printed no summary: a test may have called process.exit"
  return { label, pass, output: silent ? `${output}\n${why}`.trim() : output }
}

console.log("running preflight checks...")
const results = await Promise.all(parallel.map(run))
for (const check of serial) results.push(await run(check))

const failures = results.filter((r) => !r.pass)
for (const f of failures) {
  console.log(`\n----- ${f.label} -----`)
  console.log(f.output || "(no output captured)")
}
process.exit(failures.length === 0 ? 0 : 1)
