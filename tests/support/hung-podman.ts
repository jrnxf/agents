// A stand-in for the Podman binary that hangs, for what a real Podman cannot
// show on demand. It answers `volume inspect`. Each other command waits for a
// child that holds its pipes open, as `podman unshare` does.

import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SCRIPT = `#!/bin/sh
[ "$1 $2" != "volume inspect" ] || { echo /nowhere; exit 0; }
sleep 30 &
echo "$!" >> "$0.children"
wait
`

export type HungPodman = {
  /** The path of the stand-in. */
  binary: string
  /** The process of the child of each command that hung. */
  children(): Promise<number[]>
  remove(): Promise<void>
}

export async function writeHungPodman(): Promise<HungPodman> {
  const folder = await mkdtemp(join(tmpdir(), "podman-hangs-"))
  const binary = join(folder, "stand-in")
  await writeFile(binary, SCRIPT)
  await chmod(binary, 0o755)
  return {
    binary,
    async children() {
      const text = await readFile(`${binary}.children`, "utf8")
      return text.trim().split("\n").map(Number)
    },
    async remove() {
      await rm(folder, { recursive: true, force: true })
    },
  }
}
