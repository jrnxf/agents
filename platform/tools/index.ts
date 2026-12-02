// The built-in tools of the platform (spec 6). An agent file imports them
// from here: `import { fetchPage, fs, shellRun } from "@jrnxf/agents/tools"`.

export {
  createGuardedFetch,
  isBlockedAddress,
  type GuardedFetchOptions,
  type Resolver,
} from "./address-guard"
export {
  createFetchTool,
  fetchLimits,
  fetchPage,
  readBody,
  type FetchFunction,
  type FetchToolOptions,
} from "./fetch"
export { createFsTools, fs, fsLimits } from "./fs"
export { kv, kvLimits, memoryStore } from "./kv"
export { createShellTool, shellLimits, shellRun } from "./shell"
