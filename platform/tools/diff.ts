// The diff of one write of a file tool (M4 6.3). It is the result that the
// model gets and what the transcript shows (D6). The `diff` library (jsdiff)
// computes it.

import { createTwoFilesPatch, FILE_HEADERS_ONLY } from "diff"

import type { ToolSandbox } from "../define"
import { cleanText, cutOutput, outputLimits } from "./output"
import { logFolder } from "./sandbox"

/**
 * The longest time for one diff. It runs in the service, which serves every
 * run, so it must end. No data supports the value.
 */
const DIFF_MS = 1000

/**
 * The unified diff of a file that went from `before` to `after`, clean and
 * cut. `before` is undefined for a new file. A diff over the limit goes in
 * full to the log folder of the call, which the cut names.
 */
export async function diffResult(
  sandbox: ToolSandbox,
  callId: string,
  path: string,
  before: string | undefined,
  after: string
): Promise<string> {
  const patch = createTwoFilesPatch(
    before === undefined ? "/dev/null" : path,
    path,
    before ?? "",
    after,
    undefined,
    undefined,
    { headerOptions: FILE_HEADERS_ONLY, timeout: DIFF_MS }
  )
  if (patch === undefined) {
    return `Wrote ${path}. The old and the new text differ too much to compute a diff.`
  }
  const text = cleanText(patch)
  const log = `${logFolder(callId)}/diff`
  if (text.length > outputLimits.maxChars) {
    await sandbox.writeFile(log, new TextEncoder().encode(text))
  }
  return cutOutput(text, log)
}
