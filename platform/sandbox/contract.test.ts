// The sandbox contract against the fake. `bun run test:sandbox` runs the same
// contract against Podman (podman.sandbox.ts).

import { contractScript, sandboxContract } from "../../tests/support/sandbox"
import { createFakeSandbox } from "./fake"

sandboxContract({
  name: "fake",
  sandbox: createFakeSandbox({ script: contractScript }),
  spec: {
    image: "fake",
    limits: { memoryMb: 256, cpus: 1, pids: 64, diskMb: 1024 },
  },
  timeoutMs: 5_000,
})
