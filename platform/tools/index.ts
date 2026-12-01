// The built-in tools of the platform (spec 6). An agent file imports them
// from here: `import { fetchPage, fs, shellRun } from "@/platform/tools"`.

export { createGuardedFetch, isBlockedAddress } from "./address-guard"
export { createFetchTool, fetchLimits, fetchPage } from "./fetch"
export { createFsTools, fs, fsLimits } from "./fs"
export { kv, kvLimits, memoryStore } from "./kv"
export { createShellTool, shellLimits, shellRun } from "./shell"
