// The path of the Electron binary. The electron package has no install
// script, so `bun install` downloads no binary: a job that only type-checks
// or unit-tests the shell needs none. The first command that runs Electron
// downloads it here (about 100 MB, then cached by @electron/get).

import { existsSync } from "node:fs"
import { dirname, join } from "node:path"

export async function electronBinary(): Promise<string> {
  const pkg = dirname(Bun.resolveSync("electron/package.json", import.meta.dir))
  if (!existsSync(join(pkg, "path.txt"))) {
    const install = Bun.spawn(["bun", join(pkg, "install.js")], {
      stdout: "inherit",
      stderr: "inherit",
    })
    if ((await install.exited) !== 0) {
      throw new Error("The Electron binary did not download.")
    }
  }
  const relative = (await Bun.file(join(pkg, "path.txt")).text()).trim()
  return join(pkg, "dist", relative)
}
