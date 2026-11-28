import * as React from "react"

import {
  agentById,
  ci211Base,
  ci211Fail,
  ci212Approved,
  ci212Ask,
  ci212Base,
  ci212Denied,
  dd188Base,
  dr36Base,
  dr37Base,
  dr37Script,
  genericBase,
  initialRuns,
  manualScript,
  retryScript,
  TODAY,
  type Run,
  type RunStatus,
  type Step,
} from "@/lib/data"

export type Route =
  | { screen: "home" }
  | { screen: "agent"; agent: string }
  | { screen: "run"; run: string }
  | { screen: "usage" }

export type State = {
  route: Route
  /** Three-pane shape only: which run list the middle pane shows. */
  scope: "all" | string
  runs: Run[]
  start: { open: boolean; agent: string }
  queued: Record<string, string | undefined>
  /** Bumps when the demo is reset, to restart every animation. */
  epoch: number
}

export type Action =
  | { type: "go"; route: Route; scope?: State["scope"] }
  | { type: "start-open"; agent?: string }
  | { type: "start-close" }
  | { type: "start-run"; agent: string; input: string; at?: number }
  | { type: "approve"; run: string }
  | { type: "deny"; run: string }
  | { type: "finish"; run: string }
  | { type: "retry"; run: string; from: "start" | "step"; at?: number }
  | { type: "cancel"; run: string }
  | { type: "steer"; run: string; text: string }
  | { type: "unqueue"; run: string }
  | { type: "reset"; route?: Route }

export const initialState = (route: Route = { screen: "home" }): State => ({
  route,
  scope: "all",
  runs: initialRuns,
  start: { open: false, agent: "deep-research" },
  queued: { "deep-research-37": "Skip vendor blogs. Use primary docs only." },
  epoch: 0,
})

const patch = (runs: Run[], id: string, p: Partial<Run>) =>
  runs.map((r) => (r.id === id ? { ...r, ...p } : r))

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "go": {
      let scope = action.scope ?? state.scope
      if (action.route.screen === "home") scope = "all"
      if (action.route.screen === "agent") scope = action.route.agent
      return { ...state, route: action.route, scope }
    }
    case "start-open":
      return {
        ...state,
        start: { open: true, agent: action.agent ?? state.start.agent },
      }
    case "start-close":
      return { ...state, start: { ...state.start, open: false } }
    case "start-run": {
      const agent = agentById(action.agent)
      const n =
        Math.max(
          ...state.runs.filter((r) => r.agent === agent.id).map((r) => r.n)
        ) + 1
      const run: Run = {
        id: `${agent.id}-${n}`,
        agent: agent.id,
        n,
        status: "running",
        title:
          action.input ||
          (agent.id === "daily-digest"
            ? "Digest, started by hand"
            : "Manual run"),
        trigger: "Manual",
        started: "Fri 14:22",
        day: TODAY,
        time: "14:22",
        secs: 20,
        fold: undefined,
        dur: "0:00",
        cost: agent.pool === "plan" ? "0%" : "$0.00",
        tokens: "0",
        summary: "Started by hand just now",
        elapsed: -(action.at ?? 0),
        transcript: "manual",
        phase: "play",
      }
      return {
        ...state,
        runs: [run, ...state.runs],
        start: { ...state.start, open: false },
        route: { screen: "run", run: run.id },
      }
    }
    case "approve":
      return {
        ...state,
        runs: patch(state.runs, action.run, {
          status: "running",
          phase: "approved",
          summary: "Approved. Creating the issue",
        }),
      }
    case "deny":
      return {
        ...state,
        runs: patch(state.runs, action.run, {
          status: "running",
          phase: "denied",
          summary: "Denied. The agent reads your answer",
        }),
      }
    case "finish": {
      const run = state.runs.find((r) => r.id === action.run)
      if (!run || run.status !== "running") return state
      const summary =
        run.phase === "approved"
          ? "Created issue #482"
          : run.phase === "denied"
            ? "You denied github.create_issue"
            : run.transcript === "manual" && run.agent === "daily-digest"
              ? "Read 9 feeds"
              : "Issue #476 already covers the failure"
      return {
        ...state,
        runs: patch(state.runs, action.run, {
          status: run.phase === "denied" ? "cancelled" : "succeeded",
          phase: `done-${run.phase}`,
          summary,
          dur: run.transcript === "ci212" ? "2m 01s" : "0m 12s",
          cost:
            run.transcript === "ci212"
              ? "$0.08"
              : run.cost.startsWith("$")
                ? "$0.02"
                : run.cost,
        }),
      }
    }
    case "retry": {
      const src = state.runs.find((r) => r.id === action.run)!
      const n =
        Math.max(
          ...state.runs.filter((r) => r.agent === src.agent).map((r) => r.n)
        ) + 1
      const run: Run = {
        ...src,
        id: `${src.agent}-${n}`,
        n,
        status: "running",
        trigger: "Retry",
        started: "Fri 14:22",
        day: TODAY,
        time: "14:22",
        secs: 20,
        fail: undefined,
        dur: "0:00",
        cost: "$0.00",
        tokens: "0",
        elapsed: -(action.at ?? 0),
        summary:
          action.from === "step"
            ? `Retry of #${src.n} from step 3`
            : `Retry of #${src.n} from the start`,
        transcript: action.from === "step" ? "retry-step" : "retry-start",
        phase: "play",
      }
      return {
        ...state,
        runs: [run, ...state.runs],
        route: { screen: "run", run: run.id },
      }
    }
    case "cancel":
      return {
        ...state,
        runs: patch(state.runs, action.run, {
          status: "cancelled",
          phase: "cancelled",
          summary: "You cancelled it just now",
        }),
      }
    case "steer":
      return {
        ...state,
        queued: { ...state.queued, [action.run]: action.text },
      }
    case "unqueue":
      return { ...state, queued: { ...state.queued, [action.run]: undefined } }
    case "reset":
      return {
        ...initialState(action.route ?? state.route),
        epoch: state.epoch + 1,
      }
  }
}

const endMarker = (text: string): Step => ({
  id: "m-end",
  kind: "marker",
  text,
})
const reuse = (steps: Step[]) =>
  steps.map((s) => (s.kind === "tool" ? { ...s, reused: true } : s))
const playable = (steps: Step[]) =>
  steps.map((s) => (s.kind === "tool" ? { ...s, playMs: s.playMs ?? 900 } : s))

/** Which steps a run shows, and which steps the demo plays live. */
export function resolveTranscript(run: Run): {
  base: Step[]
  script: Step[]
  live: boolean
} {
  const cancelled =
    run.phase === "cancelled"
      ? [endMarker("You cancelled the run · Fri 14:22")]
      : []
  switch (run.transcript) {
    case "dr37":
      return run.status === "running"
        ? { base: dr37Base, script: dr37Script, live: true }
        : { base: [...dr37Base, ...cancelled], script: [], live: false }
    case "ci212":
      if (run.phase === "waiting")
        return { base: [...ci212Base, ci212Ask], script: [], live: false }
      if (run.phase === "approved")
        return { base: ci212Base, script: ci212Approved, live: false }
      if (run.phase === "denied")
        return { base: ci212Base, script: ci212Denied, live: false }
      if (run.phase === "done-approved")
        return {
          base: [
            ...ci212Base,
            ...ci212Approved,
            endMarker("Run finished · 2m 01s · $0.08"),
          ],
          script: [],
          live: false,
        }
      if (run.phase === "done-denied")
        return {
          base: [
            ...ci212Base,
            ...ci212Denied,
            endMarker("Run ended after your denial · 2m 01s · $0.08"),
          ],
          script: [],
          live: false,
        }
      return { base: [...ci212Base, ...cancelled], script: [], live: false }
    case "ci211":
      return { base: [...ci211Base, ci211Fail], script: [], live: false }
    case "retry-step": {
      const head: Step[] = [
        {
          id: "m0",
          kind: "marker",
          text: "Retry of run #211 from step 3 · steps 1 to 2 reused · Fri 14:22",
        },
        ...reuse(ci211Base.slice(1)),
      ]
      if (run.phase === "play")
        return { base: head, script: retryScript, live: false }
      if (run.phase === "cancelled")
        return { base: [...head, ...cancelled], script: [], live: false }
      return {
        base: [
          ...head,
          ...retryScript,
          endMarker("Run finished · 0m 12s · $0.02"),
        ],
        script: [],
        live: false,
      }
    }
    case "retry-start": {
      const head: Step[] = [
        {
          id: "m0",
          kind: "marker",
          text: "Retry of run #211 from the start · Fri 14:22",
        },
      ]
      const steps = [...playable(ci211Base.slice(1)), ...retryScript]
      if (run.phase === "play")
        return { base: head, script: steps, live: false }
      if (run.phase === "cancelled")
        return { base: [...head, ...cancelled], script: [], live: false }
      return {
        base: [...head, ...steps, endMarker("Run finished · 0m 12s · $0.02")],
        script: [],
        live: false,
      }
    }
    case "manual": {
      const agent = agentById(run.agent)
      const head: Step[] = [
        {
          id: "m0",
          kind: "marker",
          text: `Started by hand · Fri 14:22 · ${agent.model} on ${agent.pool === "plan" ? "plan limits" : "API credits"}`,
        },
        ...(run.title &&
        run.title !== "Manual run" &&
        run.title !== "Digest, started by hand"
          ? [{ id: "u0", kind: "user" as const, text: run.title }]
          : []),
      ]
      const script = manualScript(run.agent)
      if (run.phase === "play")
        return { base: head, script, live: run.agent === "deep-research" }
      if (run.phase === "cancelled")
        return { base: [...head, ...cancelled], script: [], live: false }
      return {
        base: [...head, ...script, endMarker("Run finished")],
        script: [],
        live: false,
      }
    }
    case "dr36":
      return { base: dr36Base, script: [], live: false }
    case "dd188":
      return { base: dd188Base, script: [], live: false }
    default:
      return { base: genericBase(run), script: [], live: false }
  }
}

export const isLive = (s: RunStatus) => s === "running" || s === "waiting"

type Ctx = {
  state: State
  dispatch: React.Dispatch<Action>
  tick: number
  frame: HTMLElement | null
}
const AppContext = React.createContext<Ctx | null>(null)

export function useApp() {
  const ctx = React.useContext(AppContext)
  if (!ctx) throw new Error("useApp outside AppProvider")
  return ctx
}

export function AppProvider({
  state,
  dispatch,
  frame,
  children,
}: {
  state: State
  dispatch: React.Dispatch<Action>
  frame: HTMLElement | null
  children: React.ReactNode
}) {
  const [tick, setTick] = React.useState(0)
  React.useEffect(() => {
    const t = setInterval(() => setTick((v) => v + 1), 1000)
    return () => clearInterval(t)
  }, [])
  return (
    <AppContext.Provider value={{ state, dispatch, tick, frame }}>
      {children}
    </AppContext.Provider>
  )
}
