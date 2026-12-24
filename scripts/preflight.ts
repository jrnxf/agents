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

// A test gate prints its counts on its result line. When no count line shows
// (the format changed), the line says so instead of a quiet blank.
const counts: Record<string, (output: string) => string> = {
  tests: bunCounts,
  "browser tests": playwrightCounts,
}

// The last count of each word in the output, colors removed.
function lastCounts(output: string, pattern: RegExp) {
  const found = new Map<string, number>()
  for (const [, n, word] of Bun.stripANSI(output).matchAll(pattern)) {
    if (word !== undefined) found.set(word, Number(n))
  }
  return found
}

// bun test ends with lines such as " 87 pass" and " 0 fail". It prints skip
// and todo only when they are above 0, so a missing count is 0.
function bunCounts(output: string) {
  const found = lastCounts(output, /^\s*(\d+) (pass|skip|fail|todo)$/gm)
  if (found.size === 0) return "no test counts found"
  const words = ["pass", "skip", "fail"]
  if ((found.get("todo") ?? 0) > 0) words.push("todo")
  return words.map((w) => `${found.get(w) ?? 0} ${w}`).join(", ")
}

// The list reporter of Playwright ends with lines such as "  41 passed (1.2m)".
function playwrightCounts(output: string) {
  const found = lastCounts(output, /^\s*(\d+) (passed|skipped|failed|flaky)/gm)
  if (found.size === 0) return "no test counts found"
  const words = ["passed", "skipped", "failed"]
  if ((found.get("flaky") ?? 0) > 0) words.push("flaky")
  return words.map((w) => `${found.get(w) ?? 0} ${w}`).join(", ")
}

async function run({ label, cmd }: Check) {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  const pass = (await proc.exited) === 0
  const count = counts[label]
  const note = count ? ` (${count(`${stdout}${stderr}`)})` : ""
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
