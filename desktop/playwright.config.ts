import { defineConfig } from "@playwright/test"

// The hidden Electron check (bun run test:desktop). It drives the built
// shell through Playwright's `_electron`, so it needs `bun run build` and
// desktop/build.ts first: the command runs both. The window never shows.
export default defineConfig({
  testDir: "./e2e",
  // One app at a time: each run of the app takes its own Electron.
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  outputDir: "../test-results/desktop",
})
