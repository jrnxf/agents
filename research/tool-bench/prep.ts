// Fills the golden volume of each named repository (all when none is named).
// Usage: bun research/tool-bench/prep.ts [repo ...]

import { podman, prepareVolume } from "./harness"
import { commitSetup, goldenRunId, repos as round1Repos } from "./repos"
import { round2Repos } from "./round2"

const repos: Record<string, { setup: string }> = { ...round1Repos, ...round2Repos }
const wanted = process.argv.slice(2).filter((r) => r in repos)
const list = wanted.length > 0 ? wanted : Object.keys(round1Repos)
await Promise.all(
  list.map(async (repo) => {
    const runId = goldenRunId(repo)
    await podman(["volume", "rm", "-f", `agents-run-${runId}`])
    const started = Date.now()
    try {
      const result = await prepareVolume(runId, `${repos[repo].setup}\n${commitSetup}`)
      console.log(`== ${repo} ready in ${Math.round((Date.now() - started) / 1000)} s\n${result.stdout.slice(-2000)}`)
    } catch (error) {
      console.log(`== ${repo} FAILED\n${String(error)}`)
    }
  })
)
