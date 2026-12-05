// The typed facts of a tool handler that threw: the layer and the status of
// the service that failed. They feed the failure cause of the run
// (docs/specs/run-failure.md). They come from the class of the error, never
// from its text.

import { GitHubError } from "../github/error"

export type ToolFailureFacts = {
  layer: "github" | "tool"
  /** The HTTP status of the service. Null when the error has none. */
  status: number | null
}

export function toolFailureFacts(error: unknown): ToolFailureFacts {
  if (error instanceof GitHubError) {
    return { layer: "github", status: error.status }
  }
  return { layer: "tool", status: null }
}
