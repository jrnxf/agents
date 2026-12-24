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
  { label: "old names", cmd: ["bun", "run", "scripts/old-names.ts"] },
]

const serial: Check[] = [
  { label: "pack", cmd: ["bun", "run", "pack:check"] },
  { label: "browser tests", cmd: ["bun", "run", "test:e2e"] },
]

async function run({ label, cmd }: Check) {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  const pass = (await proc.exited) === 0
  console.log(`  ${pass ? "✅" : "🚨"} ${label}`)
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
