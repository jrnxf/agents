import { availableParallelism } from "node:os"
import { defineConfig, devices } from "@playwright/test"

const audits = /(a11y|no-blue|keyboard)\.spec\.ts$/

// One worker for each two processors, from one to four. Each worker has its
// own browser, and the service and its Postgres run on the same machine. A
// GitHub runner for a private repository has two processors, and four workers
// there took the longest audits over their 30 s limit.
const workers = Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2)))

// The service starts in the global setup, on a free port, and the setup
// publishes its address in E2E_BASE_URL (see e2e/support/service.ts).
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/support/service.ts",
  // Each test starts its own run, so the tests are independent. The service
  // runs up to four runs at one time (LIVE_RUN_LIMIT default).
  fullyParallel: true,
  workers,
  retries: 0,
  forbidOnly: true,
  timeout: 30_000,
  // The final text of a run starts about eight seconds after the start.
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      testIgnore: audits,
      use: { ...devices["Desktop Chrome"] },
    },
    // The audits start many runs, and they end them. The Home screen shows
    // the five newest finished runs of all agents, so a spec that checks one
    // run there needs a quiet service. The audits wait for the other specs.
    {
      name: "audit",
      testMatch: audits,
      dependencies: ["chromium"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
})
