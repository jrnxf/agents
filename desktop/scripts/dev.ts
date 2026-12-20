// `bun run desktop`: builds the web UI and the shell, and starts Electron on
// them. The build is not packaged, so it opens a debug port (main/index.ts
// logs it). Extra arguments go to Electron.

import { join } from "node:path"

import { electronBinary } from "./electron-binary"

const desktop = join(import.meta.dir, "..")
const root = join(desktop, "..")

async function run(cmd: string[], cwd: string): Promise<void> {
  const proc = Bun.spawn(cmd, { cwd, stdout: "inherit", stderr: "inherit" })
  if ((await proc.exited) !== 0) process.exit(1)
}

await run(["bun", "run", "build"], root)
await run(["bun", join(desktop, "build.ts")], root)
const electron = Bun.spawn(
  [await electronBinary(), desktop, ...process.argv.slice(2)],
  { cwd: root, stdout: "inherit", stderr: "inherit", stdin: "inherit" },
)
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => electron.kill(signal))
}
process.exit(await electron.exited)
