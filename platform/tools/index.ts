// The built-in tools of the platform (spec 6). An agent file imports them
// from here: `import { fetchPage, kv } from "@/platform/tools"`.

export { createFetchTool, fetchLimits, fetchPage } from "./fetch"
export { kv, kvLimits, memoryStore } from "./kv"
