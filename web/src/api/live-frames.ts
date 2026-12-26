// The frames of the live runs stream (`/api/events`) as plain data: the
// parse of one frame and the list of live runs that the frames give. No
// React and no DOM, so the stream hub (./tab-streams) reads them too.
import type {
  ApiLiveFrame,
  ApiLiveRun,
  ApiRunState,
} from "@platform/http/api-types"

export const initialLiveRuns: ApiLiveRun[] = []

const endedStates = new Set<ApiRunState>(["succeeded", "failed", "cancelled"])

/** The live runs, oldest first. A new snapshot replaces the whole list. */
export function reduceLiveRuns(
  runs: ApiLiveRun[],
  frame: ApiLiveFrame,
): ApiLiveRun[] {
  switch (frame.type) {
    case "snapshot":
      return frame.runs
    case "run": {
      const known = runs.some((r) => r.id === frame.run.id)
      if (endedStates.has(frame.run.state)) {
        return known ? runs.filter((r) => r.id !== frame.run.id) : runs
      }
      return known
        ? runs.map((r) => (r.id === frame.run.id ? frame.run : r))
        : [...runs, frame.run]
    }
    case "step": {
      if (!runs.some((r) => r.id === frame.runId)) return runs
      return runs.map((r) =>
        r.id === frame.runId ? { ...r, step: frame.step } : r,
      )
    }
    case "tickets":
      // No run changed. The hook refreshes the tickets.
      return runs
    case "thread":
      // A snooze, a settle or a title. No run changed. The hook reads the
      // sidebar.
      return runs
    case "workspace":
      // An ended run, so it is not in the list. The hook reads it again.
      return runs
    case "credentials":
      // No run changed. The hook keeps the open pauses.
      return runs
    case "marks":
      // No run changed. The hook reads the marks again.
      return runs
    case "profiles":
      // No run changed. The hook reads the sidebar and the profiles again.
      return runs
    case "automations":
      // No run changed. The hook reads the automations again.
      return runs
  }
}

// Each frame type of `/api/events`. `parseLiveFrame` drops a frame whose
// name is not here, with no error. The `satisfies` fails the typecheck when
// one is missing.
const liveFrames = {
  snapshot: true,
  run: true,
  step: true,
  tickets: true,
  thread: true,
  workspace: true,
  credentials: true,
  marks: true,
  profiles: true,
  automations: true,
} as const satisfies Record<ApiLiveFrame["type"], true>

const liveFrameTypes = new Set<string>(Object.keys(liveFrames))

export function parseLiveFrame(
  event: string,
  raw: string,
): ApiLiveFrame | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null
  }
  if (!("type" in data) || data.type !== event || !liveFrameTypes.has(event)) {
    return null
  }
  // The server wrote the frame. Only its name was checked above.
  return data as ApiLiveFrame
}
