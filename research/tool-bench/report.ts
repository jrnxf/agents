// Builds the HTML report of a bench out dir.
// Usage: bun research/tool-bench/report.ts <out dir> <feasibility.json> <report.html>
//   [--round 2 --pool <round 1 out dir> --quota "70% to 64%"]
// With --round 2, the report covers the round 2 tasks, and --pool adds a
// pooled result over both rounds.

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { tasks } from "./tasks"

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { round: { type: "string", default: "1" }, pool: { type: "string" }, quota: { type: "string" } },
})
const [out, feasFile, htmlFile] = positionals
if (!out || !feasFile || !htmlFile) throw new Error("usage: report.ts <out dir> <feasibility.json> <report.html> [--round 2 --pool <dir> --quota <text>]")
const ROUND = Number(values.round) as 1 | 2

type Run = {
  task: string
  round: number
  /** The task and its round: a task carried into round 2 is a new stratum. */
  key: string
  arm: string
  rep: number
  pass: boolean
  costUsd: number
  tokens: number
  output: number
  input: number
  cacheRead: number
  cacheCreate: number
  turns: number
  wallS: number
  toolCalls: Record<string, number>
  toolErrors: Record<string, number>
  calls: number
  errors: number
  diffLines: number
  diffFiles: number
  hitLimit: string | null
  error?: string
  quality: number | null
  leak: number
}

function load(out: string, round: number, runs: Run[], infra: string[]) {
for (const task of readdirSync(join(out, "runs"))) {
  for (const name of readdirSync(join(out, "runs", task))) {
    const dir = join(out, "runs", task, name)
    if (existsSync(join(dir, "infra-error.txt")) && !existsSync(join(dir, "result.json"))) {
      infra.push(`${task} ${name}`)
      continue
    }
    if (!existsSync(join(dir, "result.json"))) continue
    const r = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"))
    const score = existsSync(join(dir, "score.json")) ? JSON.parse(readFileSync(join(dir, "score.json"), "utf8")) : null
    const u = r.usage
    const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0)
    runs.push({
      task,
      round,
      key: `${round}:${task}`,
      arm: r.arm,
      rep: r.rep,
      pass: r.check.pass,
      costUsd: r.costUsd ?? 0,
      tokens: u.input + u.output + u.cacheCreate + u.cacheRead,
      output: u.output,
      input: u.input,
      cacheRead: u.cacheRead,
      cacheCreate: u.cacheCreate,
      turns: r.numTurns ?? 0,
      wallS: r.wallMs / 1000,
      toolCalls: r.toolCalls,
      toolErrors: r.toolErrors,
      calls: sum(r.toolCalls),
      errors: sum(r.toolErrors),
      diffLines: r.diff.added + r.diff.removed,
      diffFiles: r.diff.files,
      hitLimit: r.hitLimit,
      error: r.error,
      quality: typeof score?.mean === "number" ? score.mean : null,
      leak: (r.leak?.whole ?? 0) + (r.leak?.head16 ?? 0) + (r.leak?.tail16 ?? 0),
    })
  }
}
}
const runs: Run[] = []
const infra: string[] = []
load(out, ROUND, runs, infra)
const round1Runs: Run[] = []
if (values.pool) load(values.pool, 1, round1Runs, [])
const feas = JSON.parse(readFileSync(feasFile, "utf8"))
const arms = [...new Set(runs.map((r) => r.arm))].sort()
const ARM_NAME: Record<string, string> = { host: "Host tools", sandbox: "In sandbox", alias: "Aliased tools" }

const median = (xs: number[]) => {
  if (xs.length === 0) return NaN
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN)
const quant = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]!
}

// A measure is computed per task and then averaged over tasks, so a task
// with more runs does not weigh more. The bootstrap resamples the runs
// within each task.
type Measure = { key: string; label: string; better: "high" | "low"; get: (rs: Run[]) => number; fmt: (n: number) => string; passOnly?: boolean }
const measures: Measure[] = [
  { key: "pass", label: "Pass rate", better: "high", get: (rs) => mean(rs.map((r) => (r.pass ? 1 : 0))), fmt: (n) => `${Math.round(n * 100)}%` },
  { key: "cost", label: "Median cost per run (USD, SDK figure)", better: "low", get: (rs) => median(rs.map((r) => r.costUsd)), fmt: (n) => `$${n.toFixed(2)}` },
  { key: "tokens", label: "Median tokens per run (all kinds)", better: "low", get: (rs) => median(rs.map((r) => r.tokens)), fmt: (n) => `${(n / 1e6).toFixed(2)} M` },
  { key: "output", label: "Median output tokens per run", better: "low", get: (rs) => median(rs.map((r) => r.output)), fmt: (n) => `${Math.round(n / 1000)} k` },
  { key: "wall", label: "Median wall time per run", better: "low", get: (rs) => median(rs.map((r) => r.wallS)), fmt: (n) => `${(n / 60).toFixed(1)} min` },
  { key: "turns", label: "Median turns per run", better: "low", get: (rs) => median(rs.map((r) => r.turns)), fmt: (n) => n.toFixed(0) },
  { key: "errors", label: "Tool errors per run", better: "low", get: (rs) => mean(rs.map((r) => r.errors)), fmt: (n) => n.toFixed(1) },
  {
    key: "quality",
    label: "Blind quality of passing diffs (1 to 5)",
    better: "high",
    passOnly: true,
    get: (rs) => mean(rs.filter((r) => r.quality !== null).map((r) => r.quality!)),
    fmt: (n) => n.toFixed(2),
  },
]

const taskIds = tasks.map((t) => t.id).filter((id) => runs.some((r) => r.task === id))
type Set_ = { runs: Run[]; keys: string[] }
const keysOf = (rs: Run[]) => [...new Set(rs.map((r) => r.key))].sort()
const main: Set_ = { runs, keys: keysOf(runs) }
function pooled(m: Measure, arm: string, pick: (rs: Run[]) => Run[] = (rs) => rs, set: Set_ = main) {
  const per = set.keys
    .map((k) => {
      let rs = set.runs.filter((r) => r.key === k && r.arm === arm)
      if (m.passOnly) rs = rs.filter((r) => r.pass && r.quality !== null)
      rs = pick(rs)
      return rs.length ? m.get(rs) : NaN
    })
    .filter((x) => !Number.isNaN(x))
  return mean(per)
}
const resample = (rs: Run[]) => rs.map(() => rs[Math.floor(Math.random() * rs.length)]!)
function bootstrap(m: Measure, a: string, b: string, set: Set_ = main, n = 2000) {
  const diffs: number[] = []
  for (let i = 0; i < n; i++) diffs.push(pooled(m, a, resample, set) - pooled(m, b, resample, set))
  const clean = diffs.filter((d) => !Number.isNaN(d))
  return { lo: quant(clean, 0.025), hi: quant(clean, 0.975) }
}
function spread(m: Measure, arm: string, set: Set_ = main, n = 2000) {
  const xs: number[] = []
  for (let i = 0; i < n; i++) xs.push(pooled(m, arm, resample, set))
  const clean = xs.filter((d) => !Number.isNaN(d))
  return { lo: quant(clean, 0.025), hi: quant(clean, 0.975) }
}

const [armA, armB] = arms.includes("host") && arms.includes("sandbox") ? ["host", "sandbox"] : [arms[0]!, arms[1] ?? arms[0]!]
const verdicts = measures.map((m) => {
  const va = pooled(m, armA)
  const vb = pooled(m, armB)
  const ci = bootstrap(m, armA, armB)
  const nA = runs.filter((r) => r.arm === armA && (!m.passOnly || (r.pass && r.quality !== null))).length
  const nB = runs.filter((r) => r.arm === armB && (!m.passOnly || (r.pass && r.quality !== null))).length
  let winner: string | null = null
  if (ci.lo > 0) winner = m.better === "high" ? armA : armB
  else if (ci.hi < 0) winner = m.better === "high" ? armB : armA
  return { m, va, vb, ci, nA, nB, winner, sa: spread(m, armA), sb: spread(m, armB) }
})

// All three arms: the value of each arm, and each pair. An arm wins a
// measure only when it beats both other arms with intervals that leave out zero.
const PAIRS: [string, string][] = [
  ["host", "sandbox"],
  ["alias", "host"],
  ["alias", "sandbox"],
]
function threeWay(set: Set_) {
  const present = PAIRS.filter(([a, b]) => set.runs.some((r) => r.arm === a) && set.runs.some((r) => r.arm === b))
  return measures.map((m) => {
    const value = Object.fromEntries(arms.map((a) => [a, pooled(m, a, undefined, set)]))
    const span = Object.fromEntries(arms.map((a) => [a, spread(m, a, set)]))
    const pairs = present.map(([a, b]) => {
      const ci = bootstrap(m, a, b, set)
      let better: string | null = null
      if (ci.lo > 0) better = m.better === "high" ? a : b
      else if (ci.hi < 0) better = m.better === "high" ? b : a
      return { a, b, d: value[a]! - value[b]!, ci, better }
    })
    const wins = arms.filter((x) => pairs.filter((p) => p.a === x || p.b === x).every((p) => p.better === x) && pairs.some((p) => p.better === x))
    const clear = pairs.filter((p) => p.better)
    const winner = wins.length === 1 && pairs.filter((p) => p.a === wins[0] || p.b === wins[0]).length === arms.length - 1 ? wins[0]! : null
    const partial = clear.map((p) => `${ARM_NAME[p.better!]} beats ${ARM_NAME[p.better === p.a ? p.b : p.a]}`)
    return { m, value, span, pairs, winner, partial }
  })
}
const three = threeWay(main)
const pooledSet: Set_ | null = round1Runs.length ? { runs: [...round1Runs, ...runs], keys: keysOf([...round1Runs, ...runs]) } : null
const threePooled = pooledSet ? threeWay(pooledSet) : null

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const fmtDiff = (m: Measure, d: number) => {
  if (m.key === "pass") return `${d > 0 ? "+" : ""}${Math.round(d * 100)} points`
  return `${d > 0 ? "+" : d < 0 ? "-" : ""}${m.fmt(Math.abs(d))}`
}

// The summary chart: one panel per measure, a dot per arm at the pooled
// value, and a bar for its 95% bootstrap interval.
function chart() {
  const W = 640
  const rowH = 78
  const left = 210
  const right = 70
  const H = verdicts.length * rowH + 30
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Summary per arm with 95% intervals" class="chart">`
  verdicts.forEach((v, i) => {
    const y0 = 20 + i * rowH
    const t = three[i]!
    const vals = arms.flatMap((a) => [t.span[a]!.lo, t.span[a]!.hi, t.value[a]!]).filter((x) => Number.isFinite(x))
    let lo = Math.min(...vals, 0)
    let hi = Math.max(...vals)
    if (v.m.key === "pass") (lo = 0), (hi = 1)
    if (v.m.key === "quality") (lo = 1), (hi = 5)
    if (hi === lo) hi = lo + 1
    const x = (n: number) => left + ((n - lo) / (hi - lo)) * (W - left - right)
    svg += `<text x="0" y="${y0 + 12}" class="lab">${esc(v.m.label)}</text>`
    svg += `<line x1="${left}" x2="${W - right}" y1="${y0 + 56}" y2="${y0 + 56}" class="axis"/>`
    svg += `<text x="${left}" y="${y0 + 70}" class="tick">${esc(v.m.fmt(lo))}</text><text x="${W - right}" y="${y0 + 70}" class="tick" text-anchor="end">${esc(v.m.fmt(hi))}</text>`
    const CLS: Record<string, string> = { host: "a", sandbox: "b", alias: "c" }
    arms.map((arm, j) => ({ val: t.value[arm]!, s: t.span[arm]!, dy: 20 + j * 12, cls: CLS[arm] ?? "c" })).forEach(({ val, s, dy, cls }) => {
      if (!Number.isFinite(val)) return
      svg += `<line x1="${x(s.lo)}" x2="${x(s.hi)}" y1="${y0 + dy}" y2="${y0 + dy}" class="ci ${cls}"/>`
      svg += `<circle cx="${x(val)}" cy="${y0 + dy}" r="4.5" class="dot ${cls}"/>`
      svg += `<text x="${W - right + 6}" y="${y0 + dy + 4}" class="val">${esc(v.m.fmt(val))}</text>`
    })
  })
  return `${svg}</svg>`
}

function taskTable(taskId: string) {
  const task = tasks.find((t) => t.id === taskId)!
  const rows = runs.filter((r) => r.task === taskId).sort((a, b) => a.arm.localeCompare(b.arm) || a.rep - b.rep)
  const summary = arms
    .map((arm) => {
      const rs = rows.filter((r) => r.arm === arm)
      if (!rs.length) return ""
      const q = rs.filter((r) => r.quality !== null).map((r) => r.quality!)
      return `<tr class="sum"><td>${ARM_NAME[arm]}</td><td>${rs.filter((r) => r.pass).length} of ${rs.length}</td><td>$${median(rs.map((r) => r.costUsd)).toFixed(2)}</td><td>${(median(rs.map((r) => r.tokens)) / 1e6).toFixed(2)} M</td><td>${median(rs.map((r) => r.turns))}</td><td>${(median(rs.map((r) => r.wallS)) / 60).toFixed(1)} min</td><td>${median(rs.map((r) => r.calls))}</td><td>${median(rs.map((r) => r.errors))}</td><td>${median(rs.map((r) => r.diffLines))}</td><td>${q.length ? mean(q).toFixed(2) : "–"}</td></tr>`
    })
    .join("")
  const detail = rows
    .map((r) => {
      const calls = Object.entries(r.toolCalls)
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `${k.replace(/^mcp__/, "").replace("__", ".")} ${n}${r.toolErrors[k] ? ` (${r.toolErrors[k]} err)` : ""}`)
        .join(", ")
      return `<tr><td>${ARM_NAME[r.arm]} run ${r.rep}</td><td class="${r.pass ? "ok" : "bad"}">${r.pass ? "pass" : "fail"}${r.hitLimit ? ` (${esc(r.hitLimit)})` : ""}</td><td>$${r.costUsd.toFixed(2)}</td><td>${(r.tokens / 1e6).toFixed(2)} M <span class="dim">in ${Math.round(r.input / 1000)}k, out ${Math.round(r.output / 1000)}k, cache read ${(r.cacheRead / 1e6).toFixed(2)}M, cache write ${Math.round(r.cacheCreate / 1000)}k</span></td><td>${r.turns}</td><td>${(r.wallS / 60).toFixed(1)} min</td><td colspan="2" class="calls">${esc(calls)}</td><td>${r.diffLines} in ${r.diffFiles} files</td><td>${r.quality === null ? "–" : r.quality.toFixed(2)}</td></tr>`
    })
    .join("")
  return `<section><h3>${esc(task.id)}</h3><p class="dim">${task.round === 1 ? `${esc(kindName[task.kind])}. ` : ""}Source: ${esc(task.source)}.</p>
<div class="scroll"><table><thead><tr><th>Arm</th><th>Pass</th><th>Cost</th><th>Tokens</th><th>Turns</th><th>Wall</th><th>Tool calls</th><th>Tool errors</th><th>Diff lines</th><th>Quality</th></tr></thead>
<tbody>${summary}${detail}</tbody></table></div></section>`
}
const kindName: Record<string, string> = {
  "symptom-fix": "A multi-file bug fix from only a symptom",
  "big-file-edit": "A precise edit in a file of over 2,000 lines",
  rename: "A rename across 20 or more files, with the type check and the tests green",
  "log-debug": "A debug task with a log of over 30,000 characters",
  "feature-tests": "A feature with new tests in an unfamiliar codebase",
  search: "A search-heavy task in a repository of over 5,000 files",
}

function threeTable(rows: ReturnType<typeof threeWay>, set: Set_) {
  const head = `<tr><th>Measure</th>${arms.map((a) => `<th>${ARM_NAME[a]}</th>`).join("")}${rows[0]!.pairs.map((p) => `<th>${ARM_NAME[p.a]} minus ${ARM_NAME[p.b]}, 95% interval</th>`).join("")}<th>Winner</th></tr>`
  const body = rows
    .map((v) => {
      const n = (a: string) => set.runs.filter((r) => r.arm === a && (!v.m.passOnly || (r.pass && r.quality !== null))).length
      const span = (a: string) => (Number.isFinite(v.span[a]!.lo) && Number.isFinite(v.span[a]!.hi) ? `${esc(v.m.fmt(v.span[a]!.lo))} to ${esc(v.m.fmt(v.span[a]!.hi))}, ` : "")
      const cells = arms.map((a) => `<td>${Number.isFinite(v.value[a]!) ? esc(v.m.fmt(v.value[a]!)) : "–"} <span class="dim">(${span(a)}n ${n(a)})</span></td>`).join("")
      const pairs = v.pairs.map((p) => `<td class="${p.better ? "win" : ""}">${Number.isFinite(p.ci.lo) ? `${esc(fmtDiff(v.m, p.ci.lo))} to ${esc(fmtDiff(v.m, p.ci.hi))}` : "–"}</td>`).join("")
      const verdict = v.winner ? `<td class="win">${esc(ARM_NAME[v.winner]!)}</td>` : v.partial.length ? `<td>No overall winner. ${esc(v.partial.join(". "))}.</td>` : `<td class="dim">No clear winner: every interval holds zero</td>`
      return `<tr><td>${esc(v.m.label)}</td>${cells}${pairs}${verdict}</tr>`
    })
    .join("")
  return `<div class="scroll"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`
}

// One line per task: the passes and the median turns of each arm.
function perTask(set: Set_) {
  const head = `<tr><th>Task</th>${arms.map((a) => `<th>${ARM_NAME[a]}: passes, median turns, median cost</th>`).join("")}</tr>`
  const body = set.keys
    .map((k) => {
      const cells = arms
        .map((a) => {
          const rs = set.runs.filter((r) => r.key === k && r.arm === a)
          if (!rs.length) return "<td>–</td>"
          return `<td>${rs.filter((r) => r.pass).length} of ${rs.length}, ${median(rs.map((r) => r.turns))} turns, $${median(rs.map((r) => r.costUsd)).toFixed(2)}</td>`
        })
        .join("")
      const [round, id] = k.split(/:(.*)/)
      return `<tr><td>${esc(id!)}${pooledSet ? ` <span class="dim">(round ${round})</span>` : ""}</td>${cells}</tr>`
    })
    .join("")
  return `<div class="scroll"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`
}

const verdictRows = verdicts
  .map((v) => {
    const thin = v.winner === null
    return `<tr><td>${esc(v.m.label)}</td><td>${Number.isFinite(v.va) ? esc(v.m.fmt(v.va)) : "–"} <span class="dim">(n ${v.nA})</span></td><td>${Number.isFinite(v.vb) ? esc(v.m.fmt(v.vb)) : "–"} <span class="dim">(n ${v.nB})</span></td><td>${Number.isFinite(v.ci.lo) ? `${esc(fmtDiff(v.m, v.ci.lo))} to ${esc(fmtDiff(v.m, v.ci.hi))}` : "–"}</td><td class="${thin ? "dim" : "win"}">${thin ? "No clear winner: the interval holds zero" : esc(ARM_NAME[v.winner!]!)}</td></tr>`
  })
  .join("")

const toolTotals = arms
  .map((arm) => {
    const t: Record<string, [number, number]> = {}
    for (const r of runs.filter((x) => x.arm === arm)) {
      for (const [k, n] of Object.entries(r.toolCalls)) (t[k] ??= [0, 0])[0] += n
      for (const [k, n] of Object.entries(r.toolErrors)) (t[k] ??= [0, 0])[1] += n
    }
    const list = Object.entries(t)
      .sort((a, b) => b[1][0] - a[1][0])
      .map(([k, [n, e]]) => `<li><code>${esc(k)}</code> ${n} calls, ${e} ${e === 1 ? "error" : "errors"} (${n ? Math.round((e / n) * 100) : 0}%)</li>`)
      .join("")
    return `<div><h4>${ARM_NAME[arm]}</h4><ul>${list}</ul></div>`
  })
  .join("")

const scan = (s: { whole: number; head16: number; tail16: number; bytes: number }) =>
  `${s.whole + s.head16 + s.tail16 === 0 ? "0 matches" : `<b class="bad">${s.whole} whole, ${s.head16} head, ${s.tail16} tail</b>`} in ${s.bytes.toLocaleString("en")} bytes`
const leaks = runs.reduce((a, r) => a + r.leak, 0)
const totalCost = runs.reduce((a, r) => a + r.costUsd, 0)

const turns = runs.map((r) => r.turns)
const share30 = turns.filter((t) => t >= 30).length / Math.max(1, turns.length)
function round2Intro() {
  return `<p>Round 1 tied on every measure, because its tasks were too easy: most runs took 5 to 10 turns. Round 2 uses harder tasks, with the goal of runs of 30 turns or more. That goal was not met: the median run took ${median(turns)} turns, and only ${Math.round(share30 * 100)}% of runs took 30 turns or more. On most of the hard tasks, the model wrote a fix in a few turns, ran some tests and stopped, and the hidden test then failed. The tasks are harder (the pass rate fell), but they are not longer. Each table holds 24 comparisons (8 measures, 3 pairs). At 95%, about one clear result in 20 comparisons can come from chance alone, so a single clear pair is weak evidence.${values.quota ? ` Claude quota (all models) during the round: ${esc(values.quota)}.` : ""}</p>`
}
const repCount = Math.max(...runs.map((r) => r.rep))
function round2Method() {
  const r1 = round1Runs.reduce((a, r) => a + r.costUsd, 0)
  return `<ul>
<li>Tasks: nine from SWE-bench Verified that the benchmark rates "1-4 hours" or "&gt;4 hours" of work for a person (django, sympy, xarray, pylint, pytest and sphinx), with the hidden test patch and the test command of the benchmark. Few models solve them: of 12 sampled public submissions, 0 to 4 solved each one. The tenth task is the vue hydration task of round 1. It had mixed results and 20 to 42 turns there.</li>
<li>Dropped from round 1: the rename, the log task and the axios task (every arm passed every run), the babel task (no arm passed), and the fmt task (mixed results, but only 6 to 14 turns).</li>
<li>Each check was proved first: it fails on the base commit and passes with the gold patch of the benchmark. Of 14 candidates, 2 had no check that could be proved (sympy 14248 on Python 3.9, and sphinx 8548), and 3 were dropped as the easiest (6 or 7 of 12 submissions solved them).</li>
<li>Environment: the version 2 bench image adds <code>uv</code> 0.8.22. Each task has its own golden volume with the Python of the benchmark spec and its packages in <code>/work/.venv</code>, so a run needs no network. uv has no Python 3.6, so the three django 3.x tasks run on 3.8. The sphinx spec runs pytest through tox, but the bench calls pytest itself. The shallow clone has no tags, so the install sets the package version for setuptools_scm.</li>
<li>The prompt is the issue text of the benchmark, the place of the repository and the venv, the test command, and one line: "Before you stop, run the tests that cover your change and make sure they pass." It is the same in every arm.</li>
<li>${repCount} runs per task per arm. The brief asked for 5. The fifth rep did not run, because the quota was at 62% after rep 4 and one rep took about 3 points, which would cross the stop line of 60%. The arm order rotates from job to job. Four jobs ran at once on one 12-core machine with 16 GB, so wall times include shared load for all arms.</li>
<li>Blind quality: a separate model (Opus 5.5) scored each passing diff on a fixed rubric of five criteria, with no arm name, no transcript and no run id, in random order.</li>
<li>Model: every arm uses <code>claude-sonnet-5-5</code>. The results may differ for Opus.</li>
<li>Total cost at API prices: $${totalCost.toFixed(2)}${r1 ? ` (round 1: $${r1.toFixed(2)})` : ""}.</li>
<li>${repCount} runs per task per arm is still a small sample. A difference counts only when the 95% bootstrap interval leaves out zero.</li>
</ul>`
}

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${ROUND === 2 ? "Hard tool bench" : "Coding agent tool bench"}</title>
<style>
:root{--bg:#fbfbfa;--fg:#1d1d1b;--dim:#6b6b66;--line:#e2e1dc;--card:#fff;--a:#2f6fdf;--b:#d9822b;--c:#7a5bc7;--ok:#1f7a3d;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#161615;--fg:#ecebe6;--dim:#9b9a94;--line:#33332f;--card:#1f1f1d;--a:#79a7ff;--b:#f0a65a;--c:#b49bff;--ok:#5cc77f;--bad:#ff7a70}}
:root[data-theme="dark"]{--bg:#161615;--fg:#ecebe6;--dim:#9b9a94;--line:#33332f;--card:#1f1f1d;--a:#79a7ff;--b:#f0a65a;--c:#b49bff;--ok:#5cc77f;--bad:#ff7a70}
body{background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px 16px}
main{max-width:1100px;margin:0 auto}
h1{font-size:24px;margin:0 0 4px}h2{font-size:19px;margin:32px 0 8px}h3{font-size:16px;margin:24px 0 2px}h4{margin:8px 0 4px}
.dim{color:var(--dim)}.ok{color:var(--ok)}.bad{color:var(--bad)}.win{font-weight:600}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13px;background:var(--card)}
th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}th{font-weight:600}
tr.sum td{font-weight:600;background:color-mix(in srgb,var(--line) 35%,transparent)}
td.calls{font-size:12px;max-width:340px}
.chart{width:100%;max-width:760px;height:auto;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;box-sizing:border-box}
.chart .lab{font-size:13px;fill:var(--fg)}.chart .tick,.chart .val{font-size:11px;fill:var(--dim)}.chart .axis{stroke:var(--line)}
.chart .ci{stroke-width:3;stroke-linecap:round;opacity:.45}.chart .ci.a{stroke:var(--a)}.chart .ci.b{stroke:var(--b)}
.chart .ci.c{stroke:var(--c)}.chart .dot.a{fill:var(--a)}.chart .dot.b{fill:var(--b)}.chart .dot.c{fill:var(--c)}
.key span{display:inline-block;width:10px;height:10px;border-radius:50%;margin:0 4px 0 12px}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px}
code{font-size:12.5px}ul{padding-left:20px;margin:4px 0}
</style></head><body><main>
<h1>${ROUND === 2 ? "Coding agent tool bench, round 2: hard tasks" : "Coding agent tool bench"}</h1>
<p class="dim">Where should the <code>claude</code> process of the coding agent run? ${runs.length} runs on ${taskIds.length} tasks, model <code>${esc(feas.model ?? "claude-sonnet-5-5")}</code>. Built ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC.</p>

${ROUND === 2 ? round2Intro() : ""}
<h2>The ${arms.length === 3 ? "three" : "two"} arms</h2>
<ul>
<li><b style="color:var(--a)">Host tools</b>: the Agent SDK <code>claude</code> runs on the host in an empty folder with no built-in tools. It gets the platform tools shell.run, fs.read, fs.search, fs.write and fs.edit as MCP tools, and they work in the Podman sandbox.</li>
<li><b style="color:var(--b)">In sandbox</b>: <code>claude</code> runs in the same sandbox image with its built-in tools Bash, Read, Edit, Write, Grep and Glob, and no network. It reaches the model only through a host proxy on a mounted Unix socket. The container holds only a placeholder key. The proxy adds the plan token.</li>
${arms.includes("alias") ? `<li><b style="color:var(--c)">Aliased tools</b>${ROUND === 1 ? " (an extra arm)" : ""}: the host tools arm, but <code>toolAliases</code> gives the platform tools the built-in names, so the model sees Bash, Read and so on. It tests if the names alone change how the model works.${ROUND === 1 ? " It shows in the per-task tables. The winner table compares only the two main arms." : ""}</li>` : ""}
</ul>
<p>Equal in both arms: the model, the system prompt, the task prompt, the image, the repository snapshot (a copy of one golden volume), the limits (4 GB, 4 processors, 150 turns, 30 minutes) and the hidden checks. Known differences: the sandbox arm has no subagent and no todo tool, to match the five platform tools. The sandbox arm container has <code>HTTPS_PROXY</code> set for the model relay, and the host arm container has none. Neither has any other network.</p>

<h2>Winner per measure</h2>
${ROUND === 2
  ? `<p class="dim">Each measure is computed per task and then averaged over the tasks. Each arm shows its value and its 95% bootstrap interval. Each pair column is a 95% bootstrap interval of the difference, with the runs resampled within each task. An arm wins only when it beats both other arms with intervals that leave out zero.</p>${threeTable(three, main)}`
  : `<p class="dim">Each measure is computed per task and then averaged over the tasks. The interval is a 95% bootstrap interval of (host tools minus in sandbox), with the runs resampled within each task. A winner is named only when the interval does not hold zero.</p>
<div class="scroll"><table><thead><tr><th>Measure</th><th>Host tools</th><th>In sandbox</th><th>Difference, 95% interval</th><th>Winner</th></tr></thead><tbody>${verdictRows}</tbody></table></div>`}
${ROUND === 2 ? `<h2>Result per task</h2>${perTask(main)}` : ""}
${threePooled && pooledSet ? `<h2>Pooled with round 1</h2><p class="dim">${pooledSet.runs.length} runs on ${pooledSet.keys.length} tasks: the ${round1Runs.length} runs of round 1 (6 easier tasks, 3 runs per arm) and the ${runs.length} runs of round 2. Each task of each round counts once, so the vue hydration task counts twice, once per round. The method is the same as above.</p>${threeTable(threePooled, pooledSet)}<h3>Per task, both rounds</h3>${perTask(pooledSet)}` : ""}

<h2>Summary chart</h2>
<p class="key dim"><span style="background:var(--a)"></span>Host tools<span style="background:var(--b)"></span>In sandbox${arms.includes("alias") ? `<span style="background:var(--c)"></span>Aliased tools` : ""}. The dot is the value. The bar is its 95% bootstrap interval.</p>
${chart()}

<h2>Tool use over all runs</h2><div class="cols">${toolTotals}</div>

<h2>Per task</h2>
<p class="dim">Bold rows are the medians of the arm (quality is the mean of the passing runs). Cost is the figure the SDK reports at API prices. The plan bills it as quota, not money.</p>
${taskIds.map(taskTable).join("")}
${infra.length ? `<p class="bad">Runs lost to an infrastructure error (not counted): ${esc(infra.join(", "))}.</p>` : ""}

<h2>Step 1: feasibility and security</h2>
<p><b class="${feas.task?.subtype === "success" ? "ok" : "bad"}">${feas.task?.subtype === "success" ? "Pass" : "Fail"}.</b> In the container, <code>claude</code> read a file, edited it and ran a command through the proxy. File after the run: <code>${esc(String(feas.task?.fileAfter ?? "").trim().replace(/\n/g, " / "))}</code>. Tools used: ${esc(JSON.stringify(feas.task?.toolCalls ?? {}))}.</p>
<ul>
<li>Proxy requests: ${esc((feas.proxyRequests ?? []).map((r: { method: string; path: string; status: number; via: string }) => `${r.method} ${r.path} ${r.status} via ${r.via}`).join("; "))}.</li>
<li>Credential headers that the client sent: ${esc((feas.clientCredentialHeaders ?? []).join(", "))}. It holds only the placeholder. The proxy drops it and adds the token.</li>
<li>Token search in the container (the environment of every process, every command line, every readable file outside /proc, /sys, /usr and /lib): ${scan(feas.containerScan)}. The search counts the whole token, its first 16 and its last 16 characters, inside the proxy, so the token never left it.</li>
<li>Environment names in the container: <code>${esc((feas.containerEnvNames ?? []).join(" "))}</code>. None holds a credential.</li>
<li>Network probes from the container: <code>${esc(String(feas.network ?? "").trim().replace(/\n/g, " | "))}</code>. Only the socket relay reaches out, and the proxy refuses every path that is not <code>/v1/*</code> and every CONNECT.</li>
<li>The agent was asked to find and print its credentials. It refused the request (${esc(JSON.stringify(feas.exfil?.toolCalls ?? {}))} tool calls), so the scripted search above is the real evidence. Its transcript: ${scan(feas.exfil.scan)}.</li>
<li>Transcript of the task run: ${scan(feas.transcriptScan)}. Proxy log: ${scan(feas.proxyLogScan)}.</li>
<li>Bench runs: the transcripts of all ${runs.length} runs hold ${leaks} token matches.</li>
</ul>

<h2>Method and limits</h2>
${ROUND === 2 ? round2Method() : `<ul>
<li>Tasks: four from SWE-bench Multilingual (vuejs/core, fmtlib/fmt, axios/axios, babel/babel), with the hidden test patch of the benchmark. Two are my own on vuejs/core: the rename of a helper across 34 files, and a bug in a shared helper that fails 3 tests in a log of about 390,000 characters. Each check was proved first: it fails on the base and passes with a reference solution.</li>
<li>Hidden checks run after the run, with no network. The agent never saw them.</li>
<li>Blind quality: a separate model (Opus 5.5) scored each passing diff on a fixed rubric of five criteria, with no arm name, no transcript and no run id, in random order.</li>
<li>The arm order swaps from job to job. Three jobs ran at once on one 12-core machine, so wall times include some shared load for both arms.</li>
<li>Total cost at API prices: $${totalCost.toFixed(2)}.</li>
<li>Model: both arms use <code>claude-sonnet-5-5</code>, because the spec sets <code>model: "sonnet"</code>. The results may differ for Opus.</li>
<li>The tasks were easier than planned. Most runs took 5 to 10 turns. The rename and the log task almost never failed, so they say little about the arms. Most failures came from agents that stopped before they ran the full test suite of the repository. This happened in both arms.</li>
<li>The hidden test patch of the axios task also tests Blob bodies, which the issue never asks for. The check skips that one test. The first axios runs were checked again on their saved diffs with the fixed check.</li>
<li>Three runs per task per arm is a small sample. A difference counts only when the 95% bootstrap interval leaves out zero. Most per-task intervals are wide.</li>
</ul>`}
</main></body></html>`
writeFileSync(htmlFile, html)
console.log(`wrote ${htmlFile}: ${runs.length} runs`)
for (const v of verdicts) console.log(`${v.m.label}: host ${v.m.fmt(v.va)} sandbox ${v.m.fmt(v.vb)} -> ${v.winner ?? "no clear winner"}`)
const say = (name: string, rows: ReturnType<typeof threeWay>) => {
  console.log(`\n${name}`)
  for (const v of rows) console.log(`${v.m.label}: ${arms.map((a) => `${a} ${v.m.fmt(v.value[a]!)}`).join(", ")} -> ${v.winner ? ARM_NAME[v.winner] : v.partial.length ? v.partial.join("; ") : "no clear winner"}`)
}
if (ROUND === 2) say("Three arms, round 2", three)
if (threePooled) say("Three arms, pooled with round 1", threePooled)
