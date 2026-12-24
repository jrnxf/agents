// Runs every gate in parallel and prints only the output of the ones that fail.
// A check in `serial` runs after the parallel ones, one at a time: the package
// check and the browser tests each build the app and start their own servers.
import process from "node:process"

type Check = { label: string; cmd: string[] }

const parallel: Check[] = [
  { label: "lint", cmd: ["bun", "run", "lint"] },
  { label: "format", cmd: ["bun", "run", "format:check"] },
  { label: "typecheck", cmd: ["bun", "run", "typecheck"] },
  { label: "tests", cmd: ["bun", "run", "test"] },
  { label: "registry", cmd: ["bun", "run", "registry:build"] },
]

const serial: Check[] = [
  { label: "pack", cmd: ["bun", "run", "pack:check"] },
  { label: "browser tests", cmd: ["bun", "run", "test:e2e"] },
]

// A test gate prints its counts on its result line. Each counter reads only
// the summary block at the end of the stream that its tool writes it to. When
// no block shows (a crash, or a new format), the line says so.
const counts: Record<string, (stdout: string, stderr: string) => string> = {
  tests: (_stdout, stderr) => bunCounts(stderr),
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
  // A quiet run starts stderr with that blank line.
  const out = `\n${Bun.stripANSI(stderr)}`
  const end = out.lastIndexOf("\nRan ")
  if (end < 0) return "no test counts found"
  const block = out.slice(out.lastIndexOf("\n\n", end), end)
  const pattern = /^ (\d+) (pass|skip|fail|todo|error)s?$/gm
  return tally(block, pattern, ["pass", "skip", "fail"], ["todo", "error"])
}

// The list reporter of Playwright writes its summary to stdout, as the lines
// after the last blank line: "  1 failed", a line for each failed test, then
// "  1 skipped" and "  41 passed (1.2m)". A test's own output comes before it.
function playwrightCounts(stdout: string) {
  const out = Bun.stripANSI(stdout).trimEnd()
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
  const pass = (await proc.exited) === 0
  const count = counts[label]
  const note = count ? ` (${count(stdout, stderr)})` : ""
  console.log(`  ${pass ? "✅" : "🚨"} ${label}${note}`)
  return { label, pass, output: `${stdout}${stderr}`.trim() }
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
